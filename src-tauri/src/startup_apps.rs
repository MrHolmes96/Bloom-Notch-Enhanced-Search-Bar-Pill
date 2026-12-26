//! Which apps start with Windows, exactly when that changes (written to
//! `startup-apps.log`, in diagnostics), and holding the ones the user chose.
//!
//! Any program may write any startup entry and its switch: Windows has no lock
//! for them. Apps switch themselves back on when they run or update, or lose
//! their entry. An app the user set to "Always on" or "Always off" (Settings >
//! General > Startup, kept in `bloom-startup-keep`) is put back as soon as
//! anything else changes it. The rest Bloom only looks at: it never changes
//! the entry of an app the user didn't choose, and never closes an app.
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
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, WAIT_TIMEOUT};
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumValueW, RegNotifyChangeKeyValue, RegOpenKeyExW, RegQueryValueExW,
    RegSetKeyValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_NOTIFY, KEY_READ, REG_BINARY,
    REG_EXPAND_SZ, REG_NOTIFY_CHANGE_LAST_SET, REG_NOTIFY_CHANGE_NAME, REG_SZ,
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
    /// What Windows runs, as the entry has it.
    #[serde(default)]
    command: String,
}

type Apps = BTreeMap<String, Entry>;

/// How the user wants an app to start.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
struct Kept {
    on: bool,
    /// The entry's command as last seen working, to put a lost entry back.
    #[serde(default)]
    command: String,
}

type Keep = BTreeMap<String, Kept>;

/// The setting the user's choices are kept in (JSON).
const KEEP: &str = "bloom-startup-keep";
/// Marks an entry of all users in `Apps`. Only an administrator can change
/// those, so they are shown but can't be held.
const ALL_USERS: &str = " (all users)";
/// Bloom's own entry (see `startup.rs`), which has its own switch.
const OWN: &str = "bloom";

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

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

/// An entry's command as its program and the rest.
fn split(command: &str) -> (&str, &str) {
    let command = command.trim_end_matches('\0').trim();
    if let Some(quoted) = command.strip_prefix('"') {
        quoted.split_once('"').unwrap_or((quoted, ""))
    } else {
        // Not in quotes: up to ".exe", as a path may have spaces.
        match command.to_ascii_lowercase().find(".exe") {
            Some(at) => command.split_at(at + 4),
            None => command.split_once(' ').unwrap_or((command, "")),
        }
    }
}

/// The program's file name in an entry's command, lower case.
fn exe_of(command: &str) -> String {
    split(command)
        .0
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("")
        .to_lowercase()
}

/// The program's full path, with `%...%` filled in; none when the entry
/// doesn't give one ("rundll32 ...").
fn program(command: &str) -> Option<PathBuf> {
    use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
    let given = split(command).0;
    let path = if given.contains('%') {
        let given = wide(given);
        let mut full = [0u16; 2048];
        let len =
            unsafe { ExpandEnvironmentStringsW(PCWSTR(given.as_ptr()), Some(&mut full)) } as usize;
        if len == 0 || len > full.len() {
            return None;
        }
        String::from_utf16_lossy(&full[..len - 1])
    } else {
        given.to_string()
    };
    let path = PathBuf::from(path);
    path.is_absolute().then_some(path)
}

/// Whether what an entry starts is still on this PC (taken to be when the
/// entry doesn't say where it is).
fn is_there(command: &str) -> bool {
    !command.is_empty() && program(command).is_none_or(|path| path.is_file())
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
        (HKEY_LOCAL_MACHINE, RUN, [APPROVED, APPROVED_32], ALL_USERS),
        (
            HKEY_LOCAL_MACHINE,
            RUN_32,
            [APPROVED_32, APPROVED],
            ALL_USERS,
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
            let command = text_of(&command).trim_end_matches('\0').to_string();
            apps.insert(
                format!("{name}{all_users}"),
                Entry {
                    on,
                    off_at,
                    exe: exe_of(&command),
                    command,
                },
            );
        }
    }
    apps
}

/// What has to be done so an app starts as the user chose.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Fix {
    SwitchOn,
    SwitchOff,
    /// The entry is gone, or starts a program that is: written again.
    Entry,
}

fn fix(kept: &Kept, now: Option<&Entry>, there: impl Fn(&str) -> bool) -> Option<Fix> {
    match (kept.on, now) {
        // Without an entry it doesn't start: off is off.
        (false, now) => now.is_some_and(|entry| entry.on).then_some(Fix::SwitchOff),
        // An app that was uninstalled isn't brought back.
        (true, None) => there(&kept.command).then_some(Fix::Entry),
        (true, Some(entry)) if !there(&entry.command) && there(&kept.command) => Some(Fix::Entry),
        (true, Some(entry)) => (!entry.on).then_some(Fix::SwitchOn),
    }
}

fn write(path: &str, name: &str, kind: u32, data: &[u8]) -> bool {
    let (path, name) = (wide(path), wide(name));
    unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            PCWSTR(path.as_ptr()),
            PCWSTR(name.as_ptr()),
            kind,
            Some(data.as_ptr() as *const _),
            data.len() as u32,
        )
    }
    .is_ok()
}

/// Sets Windows' switch the way Settings > Apps > Startup does: on, or off
/// with the time.
fn write_switch(approved: &str, name: &str, on: bool, at: u64) -> bool {
    let mut data = [0u8; 12];
    data[0] = if on { 2 } else { 3 };
    if !on {
        data[4..].copy_from_slice(&at.to_le_bytes());
    }
    write(approved, name, REG_BINARY.0, &data)
}

fn write_entry(run: &str, name: &str, command: &str) -> bool {
    let kind = if command.contains('%') {
        REG_EXPAND_SZ
    } else {
        REG_SZ
    };
    let data: Vec<u8> = wide(command)
        .into_iter()
        .flat_map(u16::to_le_bytes)
        .collect();
    write(run, name, kind.0, &data)
}

/// Does what `fix` said, for this user's entries.
fn put_back(run: &str, approved: &str, name: &str, kept: &Kept, fix: Fix) -> bool {
    match fix {
        Fix::SwitchOn => write_switch(approved, name, true, 0),
        Fix::SwitchOff => write_switch(approved, name, false, now()),
        Fix::Entry => {
            write_entry(run, name, &kept.command) && write_switch(approved, name, true, 0)
        }
    }
}

fn kept() -> Keep {
    APP.get()
        .and_then(|app| crate::utils::get_setting_str(app, KEEP))
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_kept(keep: &Keep) -> Result<(), String> {
    let app = APP.get().ok_or("Bloom is still starting")?;
    let text = serde_json::to_string(keep).map_err(|e| e.to_string())?;
    crate::commands::save_setting(app.clone(), KEEP.into(), serde_json::Value::String(text))
}

/// Whether an entry may be put back once more: at most five times a minute,
/// so Bloom and an app that insists don't write against each other for ever.
fn once_more(times: &mut Vec<Instant>, now: Instant) -> bool {
    times.retain(|at| now.saturating_duration_since(*at) < Duration::from_secs(60));
    let may = times.len() < 5;
    if may {
        times.push(now);
    }
    may
}

/// An app was left as it is for now (see `hold`): look again later.
static LATER: AtomicBool = AtomicBool::new(false);

/// Whether an entry that is gone may be put back: only once it has been gone
/// for a while, as an uninstaller removes the entry before the program.
fn gone_long_enough(since: &mut Option<Instant>, now: Instant) -> bool {
    let first = *since.get_or_insert(now);
    now.saturating_duration_since(first) >= Duration::from_secs(15)
}

/// Puts every app the user chose back the way they chose it (a lost entry
/// after a while, unless there is no later: `at_once`). Returns how many it
/// changed, and the ones that start with Windows again because of it.
fn hold(keep: &Keep, apps: &Apps, at_once: bool) -> (usize, Vec<String>) {
    static TIMES: Mutex<BTreeMap<String, Vec<Instant>>> = Mutex::new(BTreeMap::new());
    static GONE: Mutex<BTreeMap<String, Option<Instant>>> = Mutex::new(BTreeMap::new());
    let mut done = 0;
    let mut on_again = Vec::new();
    for (name, kept) in keep {
        let fix = fix(kept, apps.get(name), is_there);
        if let Ok(mut gone) = GONE.lock() {
            if fix != Some(Fix::Entry) {
                gone.remove(name);
            } else if !at_once
                && !gone_long_enough(gone.entry(name.clone()).or_default(), Instant::now())
            {
                LATER.store(true, Ordering::Relaxed);
                continue;
            }
        }
        let Some(fix) = fix else {
            continue;
        };
        let may = TIMES.lock().is_ok_and(|mut times| {
            once_more(times.entry(name.clone()).or_default(), Instant::now())
        });
        if !may {
            if !LATER.swap(true, Ordering::Relaxed) {
                log(&format!(
                    "  {name}: something changes it again and again; Bloom tries again later"
                ));
            }
            continue;
        }
        let what = match fix {
            Fix::SwitchOn => "switched on again",
            Fix::SwitchOff => "switched off again",
            Fix::Entry => "entry put back, on",
        };
        if put_back(RUN, APPROVED, name, kept, fix) {
            log(&format!("  {name}: {what}, as chosen in Bloom"));
            done += 1;
            if kept.on {
                on_again.push(name.clone());
            }
        } else {
            log(&format!("  {name}: Windows didn't let Bloom change it"));
        }
    }
    (done, on_again)
}

/// Whether a change was the user's own: made with Windows' Settings or Task
/// Manager in front, and not by an app that had just started.
fn by_user(front: &str, exe: &str, running: &[(String, u64)], now: u64) -> bool {
    const JUST: u64 = 30 * 10_000_000;
    let front = front.to_lowercase();
    let started = running
        .iter()
        .filter(|(name, started)| name == exe && *started > 0)
        .map(|(_, started)| *started)
        .min();
    matches!(front.as_str(), "systemsettings.exe" | "taskmgr.exe")
        && started.is_none_or(|started| now.saturating_sub(started) >= JUST)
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
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, GetForegroundWindow, GetWindowThreadProcessId,
    };
    unsafe {
        let program = |window| {
            let mut pid = 0u32;
            GetWindowThreadProcessId(window, Some(&mut pid));
            crate::commands::process_image_path(pid)
                .and_then(|path| path.rsplit('\\').next().map(str::to_string))
        };
        let window = GetForegroundWindow();
        let name = program(window);
        if name
            .as_deref()
            .is_some_and(|name| name.eq_ignore_ascii_case("ApplicationFrameHost.exe"))
        {
            // Windows' frame around an app (its Settings): the app is inside.
            let inside = FindWindowExW(
                Some(window),
                None,
                windows::core::w!("Windows.UI.Core.CoreWindow"),
                PCWSTR::null(),
            );
            if let Some(name) = inside.ok().and_then(program) {
                return name;
            }
        }
        name
    }
    .unwrap_or_else(|| "nothing".into())
}

/// What went on around a change: who was in front, what had just started.
fn around(
    names: &[(String, Option<Entry>, Option<Entry>)],
    front: &str,
    running: &[(String, u64)],
) -> String {
    const JUST: u64 = 20 * 10_000_000;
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
        "in front: {front}; {}; started in the last 20 s: {}",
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

fn last_apps() -> Option<Apps> {
    LAST.lock()
        .ok()
        .and_then(|last| last.as_ref().map(|seen| seen.apps.clone()))
}

fn list(apps: &Apps) -> String {
    apps.iter()
        .map(|(name, entry)| format!("{name}: {}", state(Some(entry))))
        .collect::<Vec<_>>()
        .join("; ")
}

/// One look, or one change to the user's choices, at a time.
static ONE: Mutex<()> = Mutex::new(());

/// Looks again, writes down what changed, and puts back what the user chose
/// otherwise. Returns the apps that start with Windows again because of it.
fn look(at_once: bool) -> Vec<String> {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let mut apps = read();
    let changed = last_apps().map_or_else(Vec::new, |last| changes(&last, &apps));
    let mut keep = kept();
    let before = keep.clone();
    if !changed.is_empty() {
        let (front, running) = (in_front(), running());
        for (name, old, new) in &changed {
            log(&format!(
                "{name}: {} -> {}",
                state(old.as_ref()),
                state(new.as_ref())
            ));
        }
        log(&format!("  {}", around(&changed, &front, &running)));
        // Switched in Windows' own Settings or Task Manager: that is the
        // user's choice from now on.
        for (name, _, new) in &changed {
            let (Some(kept), Some(new)) = (keep.get_mut(name), new) else {
                continue;
            };
            if kept.on != new.on && by_user(&front, &new.exe, &running, now()) {
                kept.on = new.on;
                log(&format!(
                    "  {name}: you switched it in Windows, so Bloom keeps it {}",
                    if new.on { "on" } else { "off" }
                ));
            }
        }
    }
    let (done, on_again) = hold(&keep, &apps, at_once);
    if done > 0 {
        apps = read();
    }
    // An update may move an app: its working command is what to put back.
    for (name, kept) in &mut keep {
        if let Some(entry) = apps.get(name) {
            if entry.command != kept.command && is_there(&entry.command) {
                kept.command = entry.command.clone();
            }
        }
    }
    if keep != before {
        let _ = save_kept(&keep);
    }
    if done > 0 || !changed.is_empty() {
        remember(apps);
        if let Some(app) = APP.get() {
            use tauri::Emitter;
            let _ = app.emit("startup-apps-changed", ());
        }
    }
    on_again
}

/// Windows had already passed an app by at sign-in when Bloom put its entry
/// back: it is started once, if Windows didn't start it after all.
fn start_missed(names: Vec<String>) {
    if names.is_empty() || !crate::startup_timing::with_windows() {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("bloom-startup-missed".into())
        .spawn(move || {
            // Windows starts its startup apps over the first minute or so.
            std::thread::sleep(Duration::from_secs(120));
            let (keep, running) = (kept(), running());
            for name in names {
                let Some(kept) = keep.get(&name).filter(|kept| kept.on) else {
                    continue;
                };
                let exe = exe_of(&kept.command);
                if running.iter().any(|(running, _)| *running == exe) {
                    continue;
                }
                let started = run(&kept.command);
                log(&format!(
                    "{name}: Windows didn't start it at this sign-in; {}",
                    if started {
                        "Bloom started it"
                    } else {
                        "Bloom couldn't start it either"
                    }
                ));
            }
        });
}

/// Runs an entry's command.
fn run(command: &str) -> bool {
    use std::os::windows::process::CommandExt;
    let Some(path) = program(command) else {
        return false;
    };
    let mut start = std::process::Command::new(&path);
    if let Some(folder) = path.parent().filter(|folder| *folder != Path::new("")) {
        start.current_dir(folder);
    }
    start.raw_arg(split(command).1.trim()).spawn().is_ok()
}

/// One app in Settings > General > Startup.
#[derive(Serialize)]
pub struct Row {
    /// The entry's name, which is what a choice is kept under.
    name: String,
    exe: String,
    on: bool,
    /// The user's choice, if they made one.
    keep: Option<bool>,
    all_users: bool,
}

fn rows(apps: &Apps, keep: &Keep) -> Vec<Row> {
    let names: std::collections::BTreeSet<&String> = apps.keys().chain(keep.keys()).collect();
    let mut rows: Vec<Row> = names
        .into_iter()
        .filter(|name| !name.eq_ignore_ascii_case(OWN))
        .map(|name| {
            let (entry, kept) = (apps.get(name), keep.get(name));
            Row {
                name: name.clone(),
                exe: entry
                    .map(|entry| entry.exe.clone())
                    .or_else(|| kept.map(|kept| exe_of(&kept.command)))
                    .unwrap_or_default(),
                on: entry.is_some_and(|entry| entry.on),
                keep: kept.map(|kept| kept.on),
                all_users: name.ends_with(ALL_USERS),
            }
        })
        .collect();
    // The ones Bloom can hold first.
    rows.sort_by_key(|row| (row.all_users, row.name.to_lowercase()));
    rows
}

#[tauri::command]
pub async fn startup_apps_list() -> Vec<Row> {
    tauri::async_runtime::spawn_blocking(|| rows(&read(), &kept()))
        .await
        .unwrap_or_default()
}

/// Windows' own Settings > Apps > Startup.
#[tauri::command]
pub fn open_startup_apps_settings() -> Result<(), String> {
    crate::desktop_menu::open_uri("ms-settings:startupapps")
}

/// "Always on" (true), "Always off" (false), or no longer held (none).
#[tauri::command]
pub async fn startup_apps_keep(name: String, keep: Option<bool>) -> Result<Vec<Row>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if name.ends_with(ALL_USERS) || name.eq_ignore_ascii_case(OWN) {
            return Err("Bloom can't hold this one".to_string());
        }
        let one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = kept();
        match keep {
            Some(on) => {
                let command = read()
                    .remove(&name)
                    .map(|entry| entry.command)
                    .or_else(|| all.get(&name).map(|kept| kept.command.clone()))
                    .ok_or("This app has no startup entry any more")?;
                all.insert(name.clone(), Kept { on, command });
            }
            None => {
                all.remove(&name);
            }
        }
        save_kept(&all)?;
        drop(one);
        log(&format!(
            "{name}: chosen in Bloom's settings: {}",
            match keep {
                Some(true) => "always on",
                Some(false) => "always off",
                None => "left to Windows",
            }
        ));
        look(true);
        Ok(rows(&read(), &kept()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Windows signs out or shuts down: how the entries were at that moment
/// (written once, by whichever of Bloom's windows hears of it first).
pub fn session_end() {
    static WRITTEN: std::sync::Once = std::sync::Once::new();
    WRITTEN.call_once(write_session_end);
}

fn write_session_end() {
    look(true);
    let apps = read();
    log(&format!(
        "Windows signs out or shuts down. Startup apps now: {}",
        list(&apps)
    ));
    remember(apps);
}

pub fn start(app: tauri::AppHandle) {
    let _ = APP.set(app);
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
            start_missed(look(true));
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
    look(false);
    while !watched.is_empty() {
        let events: Vec<HANDLE> = watched.iter().map(|(_, event)| *event).collect();
        let wait = if LATER.load(Ordering::Relaxed) {
            20_000
        } else {
            INFINITE
        };
        let answer = unsafe { WaitForMultipleObjects(&events, false, wait) };
        if answer == WAIT_TIMEOUT {
            LATER.store(false, Ordering::Relaxed);
            look(false);
            continue;
        }
        let index = answer.0 as usize;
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
        look(false);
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
            command: String::new(),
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

    #[test]
    fn the_program_and_its_arguments() {
        assert_eq!(
            split("\"C:\\Program Files\\A\\a.exe\" --hidden\0"),
            ("C:\\Program Files\\A\\a.exe", " --hidden")
        );
        assert_eq!(
            split("C:\\Program Files\\SoundSwitch\\SoundSwitch.exe"),
            ("C:\\Program Files\\SoundSwitch\\SoundSwitch.exe", "")
        );
        assert_eq!(program("rundll32 something"), None);
        assert!(is_there("%SystemRoot%\\System32\\cmd.exe /k"));
        assert!(is_there("\"C:\\Windows\\System32\\cmd.exe\" /k"));
        assert!(is_there("rundll32 something"));
        assert!(!is_there("C:\\Nowhere\\gone.exe"));
        assert!(!is_there(""));
    }

    fn entry_of(on: bool, command: &str) -> Entry {
        Entry {
            on,
            off_at: None,
            exe: exe_of(command),
            command: command.into(),
        }
    }

    #[test]
    fn what_has_to_be_put_back() {
        let there = |command: &str| command == "here.exe" || command == "moved.exe";
        let kept = |on, command: &str| Kept {
            on,
            command: command.into(),
        };
        let always_on = kept(true, "here.exe");
        // As chosen, or updated to another place: left alone.
        assert_eq!(
            fix(&always_on, Some(&entry_of(true, "here.exe")), there),
            None
        );
        assert_eq!(
            fix(&always_on, Some(&entry_of(true, "moved.exe")), there),
            None
        );
        // Switched off, removed, or pointing at a copy that is gone.
        assert_eq!(
            fix(&always_on, Some(&entry_of(false, "here.exe")), there),
            Some(Fix::SwitchOn)
        );
        assert_eq!(fix(&always_on, None, there), Some(Fix::Entry));
        assert_eq!(
            fix(&always_on, Some(&entry_of(true, "old.exe")), there),
            Some(Fix::Entry)
        );
        // Uninstalled: not brought back.
        assert_eq!(fix(&kept(true, "gone.exe"), None, there), None);
        // Always off: only an entry that is on is touched.
        let always_off = kept(false, "here.exe");
        assert_eq!(
            fix(&always_off, Some(&entry_of(true, "here.exe")), there),
            Some(Fix::SwitchOff)
        );
        assert_eq!(
            fix(&always_off, Some(&entry_of(false, "here.exe")), there),
            None
        );
        assert_eq!(fix(&always_off, None, there), None);
    }

    #[test]
    fn whose_change_it_was() {
        const SECOND: u64 = 10_000_000;
        let running = |ago: u64| vec![("app.exe".to_string(), 1000 * SECOND - ago * SECOND)];
        let mine =
            |front, running: &[(String, u64)]| by_user(front, "app.exe", running, 1000 * SECOND);
        assert!(mine("SystemSettings.exe", &running(600)));
        assert!(mine("Taskmgr.exe", &[]));
        // The app itself, or anything else, in front.
        assert!(!mine("app.exe", &running(600)));
        assert!(!mine("explorer.exe", &[]));
        // The app had just started with Settings open: that was the app.
        assert!(!mine("SystemSettings.exe", &running(3)));
    }

    #[test]
    fn no_endless_fight() {
        let start = Instant::now();
        let mut times = Vec::new();
        for second in 0..5 {
            assert!(once_more(&mut times, start + Duration::from_secs(second)));
        }
        assert!(!once_more(&mut times, start + Duration::from_secs(6)));
        assert!(once_more(&mut times, start + Duration::from_secs(61)));
    }

    #[test]
    fn uninstalling_is_left_alone() {
        let start = Instant::now();
        let mut since = None;
        assert!(!gone_long_enough(&mut since, start));
        assert!(!gone_long_enough(
            &mut since,
            start + Duration::from_secs(5)
        ));
        assert!(gone_long_enough(
            &mut since,
            start + Duration::from_secs(20)
        ));
    }

    #[test]
    fn starts_what_an_entry_says() {
        assert!(run("\"C:\\Windows\\System32\\cmd.exe\" /c exit"));
        assert!(run("%SystemRoot%\\System32\\cmd.exe /c exit"));
        assert!(!run("C:\\Nowhere\\gone.exe --hidden"));
    }

    /// Against Windows' real registry, in keys of its own: what Bloom writes
    /// is read back the way Windows writes it.
    #[test]
    fn put_back_in_the_registry() {
        const HERE: &str = "Software\\Bloom tests\\startup apps";
        let run = format!("{HERE}\\Run");
        let approved = format!("{HERE}\\Approved");
        let cmd = "C:\\Windows\\System32\\cmd.exe";
        let see = || {
            let entry = Key::open(HKEY_CURRENT_USER, &run, false)
                .and_then(|key| key.value("App"))
                .map(|data| text_of(&data));
            let on = Key::open(HKEY_CURRENT_USER, &approved, false)
                .and_then(|key| key.value("App"))
                .map(|data| (data.len(), switch(&data)));
            (entry, on)
        };
        let kept = Kept {
            on: true,
            command: cmd.into(),
        };
        // Lost altogether.
        assert!(put_back(&run, &approved, "App", &kept, Fix::Entry));
        assert_eq!(see(), (Some(format!("{cmd}\0")), Some((12, (true, None)))));
        // Off, with the time as Windows notes it; the entry stays.
        let before = now();
        assert!(put_back(&run, &approved, "App", &kept, Fix::SwitchOff));
        let (entry, off) = see();
        assert_eq!(entry, Some(format!("{cmd}\0")));
        let (12, (false, Some(at))) = off.expect("a switch") else {
            panic!("not switched off");
        };
        assert!(at >= before && at <= now());
        // And on again.
        assert!(put_back(&run, &approved, "App", &kept, Fix::SwitchOn));
        assert_eq!(see().1, Some((12, (true, None))));
        let path = wide("Software\\Bloom tests");
        unsafe {
            let _ = windows::Win32::System::Registry::RegDeleteTreeW(
                HKEY_CURRENT_USER,
                PCWSTR(path.as_ptr()),
            );
        }
    }

    #[test]
    fn the_list_in_settings() {
        let apps = Apps::from([
            ("bloom".to_string(), entry_of(true, "bloom.exe")),
            ("Steam".to_string(), entry_of(true, "steam.exe")),
            ("Audio (all users)".to_string(), entry_of(true, "audio.exe")),
        ]);
        let keep = Keep::from([(
            "SoundSwitch".to_string(),
            Kept {
                on: true,
                command: "C:\\A\\SoundSwitch.exe".into(),
            },
        )]);
        let rows = rows(&apps, &keep);
        let names: Vec<&str> = rows.iter().map(|row| row.name.as_str()).collect();
        // Not Bloom itself; a chosen app stays listed without its entry.
        assert_eq!(names, ["SoundSwitch", "Steam", "Audio (all users)"]);
        assert_eq!((rows[0].on, rows[0].keep), (false, Some(true)));
        assert_eq!(rows[0].exe, "soundswitch.exe");
        assert!(rows[2].all_users);
    }
}
