//! Which apps start with Windows, and exactly when that changes, written to
//! `startup-apps.log` (in diagnostics). Bloom only looks: it never changes
//! another app's entry.
//!
//! Windows keeps an app's startup entry in a `Run` key and the switch of
//! Settings > Apps > Startup in `StartupApproved` beside it; switching an app
//! off there also notes the time. Bloom reads both when it starts, compares
//! them with what it last saw (`startup-apps.json`), and then waits until
//! Windows says that one of the keys changed (nothing runs meanwhile). Each
//! change is written down with the time, the app in front, whether the app
//! itself was running, and what had just started, so it shows whether an
//! app, Windows or a restart did it.

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumValueW, RegNotifyChangeKeyValue, RegOpenKeyExW, RegQueryValueExW, HKEY,
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_NOTIFY, KEY_READ, REG_NOTIFY_CHANGE_LAST_SET,
    REG_NOTIFY_CHANGE_NAME,
};

const RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_32: &str = "Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run";
const APPROVED: &str =
    "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
const APPROVED_32: &str =
    "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32";

/// From 1601 to 1970, in the 100 ns steps Windows counts in.
const UNIX_EPOCH: u64 = 116_444_736_000_000_000;

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
struct Entry {
    on: bool,
    /// When Windows switched it off (its own note; FILETIME).
    #[serde(default)]
    off_at: Option<u64>,
    /// Its program's file name, lower case.
    #[serde(default)]
    exe: String,
}

type Apps = BTreeMap<String, Entry>;

#[derive(Clone, Serialize, Deserialize, Default)]
struct Seen {
    /// When Bloom last looked, as shown in the log.
    at: String,
    apps: Apps,
}

static LAST: Mutex<Option<Seen>> = Mutex::new(None);

fn log(line: &str) {
    crate::perf_log::note_to("startup-apps.log", &crate::utils::private_text(line));
}

fn file() -> Option<std::path::PathBuf> {
    crate::tray_host::config_dir().map(|dir| dir.join("startup-apps.json"))
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// An open registry key, closed with it.
struct Key(HKEY);

impl Key {
    fn open(root: HKEY, path: &str, notify: bool) -> Option<Self> {
        let path = wide(path);
        let mut key = HKEY::default();
        let access = if notify {
            KEY_READ | KEY_NOTIFY
        } else {
            KEY_READ
        };
        unsafe { RegOpenKeyExW(root, PCWSTR(path.as_ptr()), None, access, &mut key) }
            .is_ok()
            .then_some(Self(key))
    }

    /// Every value's name and data.
    fn values(&self) -> Vec<(String, Vec<u8>)> {
        let mut values = Vec::new();
        for index in 0..512u32 {
            // A value's name has at most 16,383 characters; startup entries'
            // are short, and one that isn't is passed over.
            let mut name = [0u16; 512];
            let mut name_len = name.len() as u32;
            let mut data = vec![0u8; 8192];
            let mut data_len = data.len() as u32;
            let status = unsafe {
                RegEnumValueW(
                    self.0,
                    index,
                    Some(windows::core::PWSTR(name.as_mut_ptr())),
                    &mut name_len,
                    None,
                    None,
                    Some(data.as_mut_ptr()),
                    Some(&mut data_len),
                )
            };
            if status == windows::Win32::Foundation::ERROR_MORE_DATA {
                continue;
            }
            if status.is_err() {
                break;
            }
            data.truncate(data_len as usize);
            values.push((String::from_utf16_lossy(&name[..name_len as usize]), data));
        }
        values
    }

    fn value(&self, name: &str) -> Option<Vec<u8>> {
        let name = wide(name);
        let mut data = vec![0u8; 256];
        let mut size = data.len() as u32;
        unsafe {
            RegQueryValueExW(
                self.0,
                PCWSTR(name.as_ptr()),
                None,
                None,
                Some(data.as_mut_ptr()),
                Some(&mut size),
            )
        }
        .is_ok()
        .then(|| {
            data.truncate(size as usize);
            data
        })
    }
}

impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

/// Windows' switch for an entry: on or off, and since when it is off. An
/// even first byte is on, an odd one off; when it was switched off follows.
fn switch(data: &[u8]) -> (bool, Option<u64>) {
    let on = data.first().is_none_or(|first| first % 2 == 0);
    let off_at = (!on && data.len() >= 12)
        .then(|| {
            let mut bytes = [0u8; 8];
            bytes.copy_from_slice(&data[4..12]);
            u64::from_le_bytes(bytes)
        })
        .filter(|at| *at > UNIX_EPOCH);
    (on, off_at)
}

/// The program's file name in an entry's command, lower case.
fn exe_of(command: &str) -> String {
    let command = command.trim_end_matches('\0').trim();
    let path = if let Some(quoted) = command.strip_prefix('"') {
        quoted.split('"').next().unwrap_or("")
    } else {
        // Not in quotes: up to ".exe", as a path may have spaces.
        match command.to_ascii_lowercase().find(".exe") {
            Some(at) => &command[..at + 4],
            None => command.split(' ').next().unwrap_or(""),
        }
    };
    path.rsplit(['\\', '/']).next().unwrap_or("").to_lowercase()
}

fn text_of(data: &[u8]) -> String {
    let units: Vec<u16> = data
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16_lossy(&units)
}

/// The startup entries as they are now.
fn read() -> Apps {
    let mut apps = Apps::new();
    for (root, run, switches, all_users) in [
        (HKEY_CURRENT_USER, RUN, [APPROVED, APPROVED_32], ""),
        (
            HKEY_LOCAL_MACHINE,
            RUN,
            [APPROVED, APPROVED_32],
            " (all users)",
        ),
        (
            HKEY_LOCAL_MACHINE,
            RUN_32,
            [APPROVED_32, APPROVED],
            " (all users)",
        ),
    ] {
        let Some(key) = Key::open(root, run, false) else {
            continue;
        };
        let switches: Vec<Key> = switches
            .iter()
            .filter_map(|path| Key::open(root, path, false))
            .collect();
        for (name, command) in key.values() {
            let (on, off_at) = switches
                .iter()
                .find_map(|key| key.value(&name))
                .map_or((true, None), |data| switch(&data));
            apps.insert(
                format!("{name}{all_users}"),
                Entry {
                    on,
                    off_at,
                    exe: exe_of(&text_of(&command)),
                },
            );
        }
    }
    apps
}

/// Year, month and day of a day counted from 1970.
fn date(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month, day)
}

/// A local time of Windows' (FILETIME), readable.
fn readable(local: u64) -> String {
    let seconds = (local.saturating_sub(UNIX_EPOCH) / 10_000_000) as i64;
    let (year, month, day) = date(seconds.div_euclid(86_400));
    let of_day = seconds.rem_euclid(86_400);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}",
        of_day / 3600,
        of_day / 60 % 60,
        of_day % 60
    )
}

/// A time of Windows' (FILETIME, UTC) on this PC's clock.
fn local_time(at: u64) -> String {
    let utc = FILETIME {
        dwLowDateTime: at as u32,
        dwHighDateTime: (at >> 32) as u32,
    };
    let mut local = FILETIME::default();
    let converted =
        unsafe { windows::Win32::Storage::FileSystem::FileTimeToLocalFileTime(&utc, &mut local) }
            .is_ok();
    if converted {
        readable((u64::from(local.dwHighDateTime) << 32) | u64::from(local.dwLowDateTime))
    } else {
        format!("{} UTC", readable(at))
    }
}

/// Now, in 100 ns steps from 1601 (UTC).
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| UNIX_EPOCH + (d.as_nanos() / 100) as u64)
}

fn state(entry: Option<&Entry>) -> String {
    match entry {
        None => "no entry".into(),
        Some(Entry { on: true, .. }) => "on".into(),
        Some(Entry {
            off_at: Some(at), ..
        }) => format!("off (switched off {})", local_time(*at)),
        Some(_) => "off".into(),
    }
}

/// What changed between two looks: the app's name, before, after.
fn changes(before: &Apps, after: &Apps) -> Vec<(String, Option<Entry>, Option<Entry>)> {
    let names: std::collections::BTreeSet<&String> = before.keys().chain(after.keys()).collect();
    names
        .into_iter()
        .filter_map(|name| {
            let (old, new) = (before.get(name), after.get(name));
            let same = match (old, new) {
                (Some(old), Some(new)) => old.on == new.on && old.off_at == new.off_at,
                (None, None) => true,
                _ => false,
            };
            (!same).then(|| (name.clone(), old.cloned(), new.cloned()))
        })
        .collect()
}

/// Every running program's file name (lower case) and when it started.
fn running() -> Vec<(String, u64)> {
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    let mut found = Vec::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return found;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more {
            let len = entry
                .szExeFile
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_lowercase();
            let mut started = 0u64;
            if let Ok(process) = OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION,
                false,
                entry.th32ProcessID,
            ) {
                let mut times = [FILETIME::default(); 4];
                let [created, exited, kernel, user] = &mut times;
                if GetProcessTimes(process, created, exited, kernel, user).is_ok() {
                    started = (u64::from(created.dwHighDateTime) << 32)
                        | u64::from(created.dwLowDateTime);
                }
                let _ = CloseHandle(process);
            }
            found.push((name, started));
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }
    found
}

fn in_front() -> String {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let mut pid = 0u32;
        GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid));
        crate::commands::process_image_path(pid)
    }
    .and_then(|path| path.rsplit('\\').next().map(str::to_string))
    .unwrap_or_else(|| "nothing".into())
}

/// What went on around a change: who was in front, what had just started.
fn around(names: &[(String, Option<Entry>, Option<Entry>)]) -> String {
    const JUST: u64 = 20 * 10_000_000;
    let running = running();
    let now = now();
    let own: Vec<String> = names
        .iter()
        .filter_map(|(_, old, new)| new.as_ref().or(old.as_ref()))
        .map(|entry| entry.exe.clone())
        .filter(|exe| !exe.is_empty())
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .map(|exe| {
            match running
                .iter()
                .filter(|(name, _)| *name == exe)
                .map(|(_, started)| *started)
                .min()
            {
                Some(0) => format!("{exe} is running"),
                Some(started) => format!("{exe} is running since {}", local_time(started)),
                None => format!("{exe} isn't running"),
            }
        })
        .collect();
    let just: std::collections::BTreeSet<&str> = running
        .iter()
        .filter(|(_, started)| *started > 0 && now.saturating_sub(*started) < JUST)
        .map(|(name, _)| name.as_str())
        .collect();
    let just: Vec<&str> = just.into_iter().take(12).collect();
    format!(
        "in front: {}; {}; started in the last 20 s: {}",
        in_front(),
        if own.is_empty() {
            "its program isn't known".to_string()
        } else {
            own.join(", ")
        },
        if just.is_empty() {
            "nothing".to_string()
        } else {
            just.join(", ")
        }
    )
}

/// Remembers what was seen, for the next look and the next start.
fn remember(apps: Apps) {
    let seen = Seen {
        at: local_time(now()),
        apps,
    };
    if let (Some(path), Ok(text)) = (file(), serde_json::to_string(&seen)) {
        let _ = std::fs::write(path, text);
    }
    if let Ok(mut last) = LAST.lock() {
        *last = Some(seen);
    }
}

fn last_apps() -> Apps {
    LAST.lock()
        .ok()
        .and_then(|last| last.as_ref().map(|seen| seen.apps.clone()))
        .unwrap_or_default()
}

fn list(apps: &Apps) -> String {
    apps.iter()
        .map(|(name, entry)| format!("{name}: {}", state(Some(entry))))
        .collect::<Vec<_>>()
        .join("; ")
}

/// Looks again, and writes down what changed.
fn look() {
    let apps = read();
    let changed = changes(&last_apps(), &apps);
    if changed.is_empty() {
        return;
    }
    let around = around(&changed);
    for (name, old, new) in &changed {
        log(&format!(
            "{name}: {} -> {}",
            state(old.as_ref()),
            state(new.as_ref())
        ));
    }
    log(&format!("  {around}"));
    remember(apps);
}

/// Windows signs out or shuts down: how the entries were at that moment
/// (written once, by whichever of Bloom's windows hears of it first).
pub fn session_end() {
    static WRITTEN: std::sync::Once = std::sync::Once::new();
    WRITTEN.call_once(write_session_end);
}

fn write_session_end() {
    look();
    let apps = read();
    log(&format!(
        "Windows signs out or shuts down. Startup apps now: {}",
        list(&apps)
    ));
    remember(apps);
}

pub fn start() {
    let _ = std::thread::Builder::new()
        .name("bloom-startup-apps".into())
        .spawn(|| {
            let before: Option<Seen> = file()
                .and_then(|path| std::fs::read_to_string(path).ok())
                .and_then(|text| serde_json::from_str(&text).ok());
            let apps = read();
            match before {
                Some(before) => {
                    let changed = changes(&before.apps, &apps);
                    if changed.is_empty() {
                        log(&format!(
                            "Bloom started. Startup apps as Bloom last saw them ({})",
                            before.at
                        ));
                    } else {
                        log(&format!(
                            "Bloom started. Changed while Bloom wasn't running (since {}):",
                            before.at
                        ));
                        for (name, old, new) in &changed {
                            log(&format!(
                                "  {name}: {} -> {}",
                                state(old.as_ref()),
                                state(new.as_ref())
                            ));
                        }
                    }
                }
                None => log("Bloom started; its first look at the startup apps"),
            }
            log(&format!("Startup apps now: {}", list(&apps)));
            remember(apps);
            watch();
        });
}

/// Waits for changes, for as long as Bloom runs.
fn watch() {
    use windows::Win32::System::Threading::{CreateEventW, WaitForMultipleObjects, INFINITE};
    let mut watched: Vec<(Key, HANDLE)> = Vec::new();
    for (root, path) in [
        (HKEY_CURRENT_USER, RUN),
        (HKEY_CURRENT_USER, APPROVED),
        (HKEY_CURRENT_USER, APPROVED_32),
        (HKEY_LOCAL_MACHINE, RUN),
        (HKEY_LOCAL_MACHINE, RUN_32),
        (HKEY_LOCAL_MACHINE, APPROVED),
        (HKEY_LOCAL_MACHINE, APPROVED_32),
    ] {
        let Some(key) = Key::open(root, path, true) else {
            continue;
        };
        let Ok(event) = (unsafe { CreateEventW(None, false, false, PCWSTR::null()) }) else {
            continue;
        };
        if ask(&key, event) {
            watched.push((key, event));
        }
    }
    // Anything that changed before Windows was asked.
    look();
    while !watched.is_empty() {
        let events: Vec<HANDLE> = watched.iter().map(|(_, event)| *event).collect();
        let index = unsafe { WaitForMultipleObjects(&events, false, INFINITE) }.0 as usize;
        if index >= watched.len() {
            return;
        }
        // Asked again first, so nothing is missed while Bloom reads. A key
        // that is gone can't be asked about any more.
        if !ask(&watched[index].0, watched[index].1) {
            let (_, event) = watched.remove(index);
            unsafe {
                let _ = CloseHandle(event);
            }
        }
        // An entry and its switch are often written one after the other.
        std::thread::sleep(std::time::Duration::from_millis(250));
        look();
    }
}

/// Has Windows say so, once, when something in the key changes.
fn ask(key: &Key, event: HANDLE) -> bool {
    unsafe {
        RegNotifyChangeKeyValue(
            key.0,
            false,
            REG_NOTIFY_CHANGE_NAME | REG_NOTIFY_CHANGE_LAST_SET,
            Some(event),
            true,
        )
    }
    .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_switch() {
        assert_eq!(switch(&[]), (true, None));
        assert_eq!(switch(&[2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), (true, None));
        assert_eq!(switch(&[6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), (true, None));
        // Off, without and with the time it was switched off.
        assert_eq!(switch(&[3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), (false, None));
        let at = UNIX_EPOCH + 10_000_000;
        let mut data = vec![3, 0, 0, 0];
        data.extend_from_slice(&at.to_le_bytes());
        assert_eq!(switch(&data), (false, Some(at)));
        assert_eq!(switch(&[3]), (false, None));
    }

    #[test]
    fn the_program_of_an_entry() {
        let exe = |command| exe_of(command);
        assert_eq!(
            exe("\"C:\\Program Files\\SoundSwitch\\SoundSwitch.exe\" --silent\0"),
            "soundswitch.exe"
        );
        assert_eq!(
            exe("C:\\Program Files\\ePOE Overlay\\ePOE Overlay.exe --hidden"),
            "epoe overlay.exe"
        );
        assert_eq!(exe("rundll32 something"), "rundll32");
        assert_eq!(exe(""), "");
    }

    #[test]
    fn dates() {
        assert_eq!(date(0), (1970, 1, 1));
        assert_eq!(date(59), (1970, 3, 1));
        // Leap days, and the year's end.
        assert_eq!(date(11_016), (2000, 2, 29));
        assert_eq!(date(20_818), (2026, 12, 31));
        assert_eq!(date(20_819), (2027, 1, 1));
        let at = UNIX_EPOCH + (20_813 * 86_400 + 10 * 3600 + 7 * 60 + 2) * 10_000_000;
        assert_eq!(readable(at), "2026-12-26 10:07:02");
    }

    #[test]
    fn what_changed() {
        let entry = |on, off_at| Entry {
            on,
            off_at,
            exe: String::new(),
        };
        let before = Apps::from([
            ("SoundSwitch".to_string(), entry(true, None)),
            ("ePOE Overlay".to_string(), entry(false, Some(5))),
            ("Steam".to_string(), entry(true, None)),
            ("Gone".to_string(), entry(true, None)),
        ]);
        let after = Apps::from([
            ("SoundSwitch".to_string(), entry(false, Some(9))),
            ("ePOE Overlay".to_string(), entry(true, None)),
            ("Steam".to_string(), entry(true, None)),
            ("New".to_string(), entry(true, None)),
        ]);
        let changed: Vec<String> = changes(&before, &after)
            .into_iter()
            .map(|(name, _, _)| name)
            .collect();
        assert_eq!(changed, ["Gone", "New", "SoundSwitch", "ePOE Overlay"]);
        assert!(changes(&after, &after).is_empty());
    }
}
