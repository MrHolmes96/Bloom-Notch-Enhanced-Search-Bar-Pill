use base64::{engine::general_purpose, Engine as _};
use std::path::PathBuf;
use std::sync::OnceLock;
use tauri::Manager;
use windows::core::Interface;
use windows::Win32::Foundation::{HGLOBAL, HWND};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_ContainerFormatPng, GUID_WICPixelFormat32bppPBGRA,
    IWICImagingFactory, WICBitmapEncoderNoCache,
};
use windows::Win32::System::Com::StructuredStorage::{CreateStreamOnHGlobal, GetHGlobalFromStream};
use windows::Win32::System::Com::{
    CoCreateInstance, IPersistFile, CLSCTX_ALL, CLSCTX_INPROC_SERVER,
};
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
use windows::Win32::UI::WindowsAndMessaging::HICON;

pub fn resolve_shortcut(path: &str) -> Option<(String, String)> {
    unsafe {
        let shell_link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_ALL).ok()?;
        let persist_file: IPersistFile = shell_link.cast().ok()?;

        let wide_path: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
        persist_file
            .Load(
                windows::core::PCWSTR(wide_path.as_ptr()),
                windows::Win32::System::Com::STGM(0),
            )
            .ok()?;

        let _ = shell_link.Resolve(HWND(std::ptr::null_mut()), 1 | 16 | 32);

        let mut buffer = [0u16; 260];
        let mut data = windows::Win32::Storage::FileSystem::WIN32_FIND_DATAW::default();
        shell_link.GetPath(&mut buffer, &mut data, 0).ok()?;

        let mut arg_buffer = [0u16; 1024];
        let _ = shell_link.GetArguments(&mut arg_buffer);

        let target = String::from_utf16_lossy(&buffer)
            .trim_matches(char::from(0))
            .to_string();
        let args = String::from_utf16_lossy(&arg_buffer)
            .trim_matches(char::from(0))
            .to_string();

        if target.trim().is_empty() {
            None
        } else {
            Some((target, args))
        }
    }
}

pub static ORIGINAL_TRAY_RECT: std::sync::Mutex<Option<windows::Win32::Foundation::RECT>> =
    std::sync::Mutex::new(None);
static ORIGINAL_SEC_TRAY_RECT: std::sync::Mutex<Option<windows::Win32::Foundation::RECT>> =
    std::sync::Mutex::new(None);
static ORIGINAL_TASKBAR_STATE: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(-1);

static TASKBAR_MARKER: OnceLock<PathBuf> = OnceLock::new();
static TASKBAR_WATCHDOG_STARTED: std::sync::Mutex<bool> = std::sync::Mutex::new(false);

/// Point the crash-recovery marker at this user's app config dir (called from setup).
pub fn init_taskbar_marker(app: &tauri::AppHandle) {
    if let Ok(dir) = app.path().app_config_dir() {
        let _ = TASKBAR_MARKER.set(dir.join("taskbar_hidden.flag"));
    }
}

/// A separate Bloom process restores Explorer's taskbar when this process is
/// terminated without running Tauri's exit handlers.
pub fn start_taskbar_watchdog() -> std::io::Result<()> {
    let mut started = TASKBAR_WATCHDOG_STARTED
        .lock()
        .map_err(|_| std::io::Error::other("taskbar watchdog lock poisoned"))?;
    if *started {
        return Ok(());
    }
    let marker = TASKBAR_MARKER.get().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "taskbar marker path unavailable",
        )
    })?;
    if let Some(dir) = marker.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::process::Command::new(std::env::current_exe()?)
        .arg("--taskbar-watchdog")
        .arg(std::process::id().to_string())
        .arg(marker)
        .spawn()?;
    *started = true;
    Ok(())
}

/// Exit code the watchdog ends a frozen Bloom with (an error code, so it is
/// treated as a crash: the taskbar is put back and Bloom is started again).
const FROZEN_EXIT: u32 = 0xE0B1_0001;
/// Checks in a row without an answer before Bloom counts as frozen (one
/// every 2 s plus up to 2 s waiting for each: 15 to 30 s).
const FROZEN_CHECKS: u32 = 8;
/// Exit code the watchdog ends Bloom with when other apps are stuck
/// together (also treated as a crash: taskbar back, Bloom started again).
const APPS_STUCK_EXIT: u32 = 0xE0B1_0002;
/// Checks in a row with two or more apps stuck (each already stuck 5 s by
/// Windows' count): about 15 to 20 s.
const STUCK_APPS_CHECKS: u32 = 5;

/// Whether Bloom's windows answer: its visible windows (the notch, the dock,
/// the pop-ups) all run on its main thread, so one of them answering is
/// enough. None shown: nothing to ask, counted as answering.
fn bloom_answers(pid: u32) -> bool {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, IsWindowVisible, SendMessageTimeoutW,
        SMTO_ABORTIFHUNG, SMTO_BLOCK, WM_NULL,
    };
    struct Search {
        pid: u32,
        found: Vec<isize>,
    }
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let search = &mut *(lparam.0 as *mut Search);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == search.pid && IsWindowVisible(hwnd).as_bool() {
            search.found.push(hwnd.0 as isize);
        }
        BOOL(1)
    }
    let mut search = Search {
        pid,
        found: Vec::new(),
    };
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut search as *mut Search as isize));
    }
    let Some(&window) = search.found.first() else {
        return true;
    };
    let mut result = 0usize;
    unsafe {
        SendMessageTimeoutW(
            HWND(window as *mut _),
            WM_NULL,
            WPARAM(0),
            LPARAM(0),
            SMTO_ABORTIFHUNG | SMTO_BLOCK,
            2000,
            Some(&mut result),
        )
        .0 != 0
    }
}

/// What Bloom's processes (Bloom and the web views that draw it) use, noted
/// in crash.log when it is high for a minute (at most every 10 minutes), so
/// a slowdown can be traced to the part that caused it.
struct UsageWatch {
    last: std::collections::HashMap<u32, u64>,
    at: std::time::Instant,
    high: u32,
    noted: Option<std::time::Instant>,
}

impl UsageWatch {
    fn new() -> Self {
        Self {
            last: std::collections::HashMap::new(),
            at: std::time::Instant::now(),
            high: 0,
            noted: None,
        }
    }

    /// Bloom and every process below it: (pid, program, processor time in
    /// 100 ns units, memory in MB).
    fn processes(root: u32) -> Vec<(u32, String, u64, u64)> {
        use windows::Win32::Foundation::{CloseHandle, FILETIME};
        use windows::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        };
        use windows::Win32::System::ProcessStatus::{
            GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
        };
        use windows::Win32::System::Threading::{
            GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        let mut all: Vec<(u32, u32, String)> = Vec::new();
        unsafe {
            let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                return Vec::new();
            };
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut ok = Process32FirstW(snapshot, &mut entry).is_ok();
            while ok {
                let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(0);
                all.push((
                    entry.th32ProcessID,
                    entry.th32ParentProcessID,
                    String::from_utf16_lossy(&entry.szExeFile[..len]),
                ));
                ok = Process32NextW(snapshot, &mut entry).is_ok();
            }
            let _ = CloseHandle(snapshot);
        }
        let mut tree = vec![root];
        let mut i = 0;
        while i < tree.len() {
            let parent = tree[i];
            for (pid, of, _) in &all {
                if *of == parent && *pid != 0 && !tree.contains(pid) {
                    tree.push(*pid);
                }
            }
            i += 1;
        }
        tree.into_iter()
            .filter_map(|pid| {
                let name = all.iter().find(|(p, _, _)| *p == pid)?.2.clone();
                unsafe {
                    let process =
                        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
                    let (mut a, mut b, mut kernel, mut user) = (
                        FILETIME::default(),
                        FILETIME::default(),
                        FILETIME::default(),
                        FILETIME::default(),
                    );
                    let times = GetProcessTimes(process, &mut a, &mut b, &mut kernel, &mut user);
                    let mut memory = PROCESS_MEMORY_COUNTERS {
                        cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
                        ..Default::default()
                    };
                    let mb = if GetProcessMemoryInfo(process, &mut memory, memory.cb).is_ok() {
                        memory.WorkingSetSize as u64 / (1024 * 1024)
                    } else {
                        0
                    };
                    let _ = CloseHandle(process);
                    times.ok()?;
                    let total =
                        |t: FILETIME| ((t.dwHighDateTime as u64) << 32) | t.dwLowDateTime as u64;
                    Some((pid, name, total(kernel) + total(user), mb))
                }
            })
            .collect()
    }

    /// One look (every 30 s).
    fn sample(&mut self, root: u32) {
        let now = std::time::Instant::now();
        let wall = now.duration_since(self.at).as_secs_f64();
        self.at = now;
        let cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1) as f64;
        let processes = Self::processes(root);
        let mut used: Vec<(f64, String, u32, u64)> = Vec::new();
        let mut next = std::collections::HashMap::new();
        for (pid, name, time, mb) in processes {
            if let Some(before) = self.last.get(&pid) {
                let busy = time.saturating_sub(*before) as f64 / 10_000_000.0;
                used.push((busy / (wall * cores) * 100.0, name, pid, mb));
            }
            next.insert(pid, time);
        }
        self.last = next;
        if wall <= 0.0 || used.is_empty() {
            return;
        }
        let total: f64 = used.iter().map(|u| u.0).sum();
        self.high = if total >= 20.0 { self.high + 1 } else { 0 };
        if self.high < 2
            || self
                .noted
                .is_some_and(|at| now.duration_since(at).as_secs() < 600)
        {
            return;
        }
        self.noted = Some(now);
        used.sort_by(|a, b| b.0.total_cmp(&a.0));
        let parts: Vec<String> = used
            .iter()
            .take(4)
            .map(|(cpu, name, pid, mb)| format!("{name} {pid}: {cpu:.0}% CPU, {mb} MB"))
            .collect();
        note_crash(&format!(
            "Bloom used {total:.0}% of the processor for a minute: {}",
            parts.join("; ")
        ));
    }
}

/// Waits for Bloom to exit, and checks every 2 s that its windows answer.
/// Frozen (no answer for 15 to 30 s in a row, not while it starts, Windows
/// sleeps or the session ends), it is ended, which puts the taskbar back and
/// starts Bloom again (see below): a frozen Bloom never holds the screen.
unsafe fn watch_until_exit(
    parent: windows::Win32::Foundation::HANDLE,
    parent_pid: u32,
) -> windows::Win32::Foundation::WAIT_EVENT {
    use windows::Win32::Foundation::WAIT_TIMEOUT;
    use windows::Win32::System::Threading::{TerminateProcess, WaitForSingleObject};
    let started = std::time::Instant::now();
    let mut misses = 0u32;
    let mut last = std::time::Instant::now();
    let mut usage = UsageWatch::new();
    let mut rounds = 0u32;
    let mut stuck_apps = 0u32;
    loop {
        let result = WaitForSingleObject(parent, 2000);
        if result != WAIT_TIMEOUT {
            return result;
        }
        rounds += 1;
        if rounds.is_multiple_of(15) {
            usage.sample(parent_pid);
        }
        let now = std::time::Instant::now();
        // A long gap means Windows slept: start counting again.
        let slept = now.duration_since(last) > std::time::Duration::from_secs(10);
        if slept || started.elapsed() < std::time::Duration::from_secs(90) || session_ending() {
            misses = 0;
            stuck_apps = 0;
            last = std::time::Instant::now();
            continue;
        }
        let answering = bloom_answers(parent_pid);
        misses = if answering { 0 } else { misses + 1 };
        // Other apps stuck together while Bloom doesn't answer either: an app
        // waits on the taskbar (its tray icon, its progress, a strip at the
        // screen's edge), and Bloom stands in for it, so Bloom steps aside.
        // While Bloom answers, the cause is elsewhere (every time it was
        // ended so, the apps stayed stuck after: JagexLauncher, Explorer),
        // and ending it only blinks the screen: noted, Bloom keeps running.
        let hung = hung_apps(parent_pid);
        stuck_apps = if hung.len() >= 2 { stuck_apps + 1 } else { 0 };
        if answering && stuck_apps == STUCK_APPS_CHECKS {
            note_crash(&format!(
                "Apps stopped responding together for {} s or more ({}); Bloom still answered, so it kept running (the cause is outside Bloom)",
                STUCK_APPS_CHECKS * 2,
                hung.join(", ")
            ));
        }
        last = std::time::Instant::now();
        let (reason, code) = if misses >= FROZEN_CHECKS {
            (
                format!(
                    "Bloom's windows stopped answering for {} s or more: ended so it starts again cleanly",
                    FROZEN_CHECKS * 2
                ),
                FROZEN_EXIT,
            )
        } else if stuck_apps >= STUCK_APPS_CHECKS && !answering {
            (
                format!(
                    "Apps stopped responding together for {} s or more ({}); Bloom didn't answer either: ended so no app can wait on it, the taskbar put back and Bloom started again",
                    STUCK_APPS_CHECKS * 2,
                    hung.join(", ")
                ),
                APPS_STUCK_EXIT,
            )
        } else {
            continue;
        };
        note_crash(&reason);
        if TerminateProcess(parent, code).is_err() {
            misses = 0;
            stuck_apps = 0;
            continue;
        }
        return WaitForSingleObject(parent, 10_000);
    }
}

/// Apps (other than Bloom) with a window that has stopped responding, as
/// Windows counts it (no answer for 5 s): shown windows only, not ones
/// Windows keeps cloaked (suspended Store apps). Each app once, by name.
fn hung_apps(bloom_pid: u32) -> Vec<String> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, IsHungAppWindow, IsWindowVisible,
    };
    struct Search {
        bloom: u32,
        pids: Vec<u32>,
    }
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let search = &mut *(lparam.0 as *mut Search);
        if !IsWindowVisible(hwnd).as_bool() || !IsHungAppWindow(hwnd).as_bool() {
            return BOOL(1);
        }
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut _,
            std::mem::size_of::<u32>() as u32,
        );
        if cloaked != 0 {
            return BOOL(1);
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid != 0 && pid != search.bloom && !search.pids.contains(&pid) {
            search.pids.push(pid);
        }
        BOOL(1)
    }
    let mut search = Search {
        bloom: bloom_pid,
        pids: Vec::new(),
    };
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut search as *mut Search as isize));
    }
    search
        .pids
        .into_iter()
        .map(|pid| {
            unsafe { crate::commands::process_image_path(pid) }
                .and_then(|path| {
                    std::path::Path::new(&path)
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                })
                .unwrap_or_else(|| format!("process {pid}"))
        })
        .collect()
}

pub fn run_taskbar_watchdog(parent_pid: u32, marker: PathBuf) {
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_INVALID_PARAMETER, WAIT_OBJECT_0,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, GetExitCodeProcess, OpenProcess, WaitForSingleObject,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    };
    // Bloom's "please quit" signal (the installer and uninstaller set it): a
    // Bloom that was asked to quit is never started again.
    let quit_name: Vec<u16> = crate::startup::QUIT_EVENT
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let quit =
        unsafe { CreateEventW(None, true, false, windows::core::PCWSTR(quit_name.as_ptr())).ok() };
    // Only treat a missing PID as an already-exited parent. Access denied or
    // another wait failure must not restore the taskbar over a live Bloom.
    let mut exit_code: Option<u32> = None;
    unsafe {
        match OpenProcess(
            PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE,
            false,
            parent_pid,
        )
        .or_else(|_| {
            OpenProcess(
                PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
                false,
                parent_pid,
            )
        }) {
            Ok(parent) => {
                let result = watch_until_exit(parent, parent_pid);
                let mut code = 0u32;
                if GetExitCodeProcess(parent, &mut code).is_ok() {
                    exit_code = Some(code);
                }
                let _ = CloseHandle(parent);
                if result != WAIT_OBJECT_0 {
                    return;
                }
            }
            Err(_) if GetLastError() == ERROR_INVALID_PARAMETER => {}
            Err(_) => {
                return;
            }
        }
    }
    let _ = TASKBAR_MARKER.set(marker.clone());
    let owned = |marker: &PathBuf| {
        std::fs::read_to_string(marker)
            .ok()
            .and_then(|contents| parse_marker_pid(&contents))
            == Some(parent_pid)
    };
    // Quit the normal way: it put everything back itself.
    if !owned(&marker) {
        return;
    }
    let asked_to_quit =
        quit.is_some_and(|event| unsafe { WaitForSingleObject(event, 0) } == WAIT_OBJECT_0);
    // Left hidden on purpose. Signing out or shutting down: Explorer keeps
    // it in auto-hide, so the next sign-in starts without a taskbar on
    // screen. Restarting: the next Bloom takes it over; should none do so
    // within 20 s, it is put back after all.
    let handover = std::fs::read_to_string(&marker)
        .ok()
        .and_then(|contents| parse_marker_handover(&contents).map(str::to_string));
    if session_ending()
        || handover.as_deref() == Some("session-end")
        || handover.as_deref() == Some("update")
    {
        return;
    }
    if handover.as_deref() == Some("restart") {
        for _ in 0..80 {
            if !owned(&marker) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
    }
    // Explorer can be restarting at the same time. Retry briefly, but never
    // act on a marker owned by a replacement Bloom process.
    let mut popups_restored = false;
    for _ in 0..120 {
        if !owned(&marker) {
            break;
        }
        // Windows' volume, brightness and notification pop-ups too, which a
        // killed Bloom also left hidden.
        if !popups_restored {
            crate::services::set_native_osd_suppressed(false);
            crate::notifications::repair_leftover();
            popups_restored = true;
        }
        restore_taskbar_after_crash();
        if !marker.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    // Bloom crashed (not stopped by the user or an installer): noted in
    // crash.log, and started again, unless it keeps crashing or another
    // Bloom has already taken over.
    let Some(code) = exit_code else {
        return;
    };
    let taken_over = std::fs::read_to_string(&marker)
        .ok()
        .and_then(|contents| parse_marker_pid(&contents))
        .is_some_and(|pid| pid != parent_pid);
    if !crashed(code) {
        return;
    }
    note_crash(&format!(
        "Bloom stopped unexpectedly: {} ({code:#010x})",
        crash_meaning(code)
    ));
    if asked_to_quit || taken_over {
        return;
    }
    if !may_restart() {
        note_crash("Not started again: it crashed three times in ten minutes");
        return;
    }
    if let Ok(exe) = std::env::current_exe() {
        if std::process::Command::new(exe)
            .arg(crate::startup::AUTOSTART_ARG)
            .spawn()
            .is_ok()
        {
            note_crash("Started Bloom again");
        }
    }
    // For the record: whether the stuck apps came back once Bloom was gone,
    // which tells whether Bloom was what they waited on.
    if code == APPS_STUCK_EXIT {
        std::thread::sleep(std::time::Duration::from_secs(5));
        let still = hung_apps(0);
        note_crash(&if still.is_empty() {
            "The stuck apps answer again since Bloom was ended".to_string()
        } else {
            format!(
                "Still stuck after Bloom was ended ({}): the cause is outside Bloom",
                still.join(", ")
            )
        });
    }
}

/// An exit code that means Bloom crashed, not that it was ended: Windows'
/// error codes (an access violation, a stack overflow, a failed check), and
/// Rust's code for a panic on the main thread. Ending it from Task Manager
/// gives 1, quitting 0.
fn crashed(code: u32) -> bool {
    code >= 0xC000_0000 || code == 101
}

fn crash_meaning(code: u32) -> &'static str {
    match code {
        0xC000_0005 => "memory access violation",
        0xC000_00FD => "stack overflow",
        0xC000_0374 => "heap corruption",
        0xC000_0409 => "a failed check (a Rust panic in a Windows callback, or a fail-fast)",
        0xC000_0017 | 0xC000_012D => "out of memory",
        0xE06D_7363 => "unhandled C++ exception",
        FROZEN_EXIT => "frozen (its windows stopped answering)",
        APPS_STUCK_EXIT => "ended because other apps were stuck",
        101 => "a Rust panic on the main thread",
        _ => "crash",
    }
}

/// At most three restarts in ten minutes, so a crash at start can't loop.
fn may_restart() -> bool {
    let Some(path) = data_file("restarts.txt") else {
        return true;
    };
    let now = get_now_ms();
    let mut recent: Vec<i64> = std::fs::read_to_string(&path)
        .unwrap_or_default()
        .lines()
        .filter_map(|line| line.trim().parse().ok())
        .filter(|at| now - at < 10 * 60 * 1000)
        .collect();
    if recent.len() >= 3 {
        return false;
    }
    recent.push(now);
    let text: Vec<String> = recent.iter().map(|at| at.to_string()).collect();
    let _ = std::fs::write(&path, text.join("\n"));
    true
}

/// A file in Bloom's data folder, found without the app (the watchdog and
/// the panic handler have none).
pub(crate) fn data_file(name: &str) -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("APPDATA")?).join(crate::data_folders::IDENTIFIER);
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join(name))
}

/// Text for the diagnostics export with nothing that says who you are: your
/// user folder (in any letter case, with either slash) becomes `%USERPROFILE%`
/// and your user name elsewhere `<you>`.
pub fn private_text(text: &str) -> String {
    let mut out = text.to_string();
    if let Some(home) = std::env::var_os("USERPROFILE").map(|h| h.to_string_lossy().to_string()) {
        for form in [home.clone(), home.replace('\\', "/")] {
            if form.len() > 3 {
                out = replace_ignoring_case(&out, &form, "%USERPROFILE%");
            }
        }
    }
    if let Some(user) = std::env::var_os("USERNAME").map(|u| u.to_string_lossy().to_string()) {
        if user.chars().count() >= 3 {
            out = replace_ignoring_case(&out, &user, "<you>");
        }
    }
    out
}

fn replace_ignoring_case(text: &str, find: &str, with: &str) -> String {
    let lower = text.to_lowercase();
    let needle = find.to_lowercase();
    // Lower-casing can change lengths outside ASCII; then match as written.
    if lower.len() != text.len() || needle.is_empty() {
        return text.replace(find, with);
    }
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(found) = lower[at..].find(&needle) {
        out.push_str(&text[at..at + found]);
        out.push_str(with);
        at += found + needle.len();
    }
    out.push_str(&text[at..]);
    out
}

/// One line in crash.log (Bloom's data folder): what went wrong, and when.
pub fn note_crash(line: &str) {
    use std::io::Write;
    let Some(path) = data_file("crash.log") else {
        return;
    };
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > 64 * 1024) {
        let _ = std::fs::remove_file(&path);
    }
    let time = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(
            file,
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02} {line}",
            time.wYear, time.wMonth, time.wDay, time.wHour, time.wMinute, time.wSecond
        );
    }
}

/// True if a previous Bloom session died without restoring the native taskbar.
pub fn taskbar_marker_exists() -> bool {
    TASKBAR_MARKER.get().is_some_and(|p| p.exists())
}

/// The marker records the user's own taskbar state (`ABM_GETSTATE`) from
/// before Bloom forced auto-hide, so a crash can't lose it. Markers written by
/// older versions only contain "1" and carry no state.
fn marker_contents(
    original_state: i32,
    pid: u32,
    primary: Option<windows::Win32::Foundation::RECT>,
    secondary: Option<windows::Win32::Foundation::RECT>,
) -> String {
    let mut contents = format!("abstate={original_state}\npid={pid}\n");
    if let Some(rect) = primary {
        contents.push_str(&format!(
            "primary={},{},{},{}\n",
            rect.left, rect.top, rect.right, rect.bottom
        ));
    }
    if let Some(rect) = secondary {
        contents.push_str(&format!(
            "secondary={},{},{},{}\n",
            rect.left, rect.top, rect.right, rect.bottom
        ));
    }
    contents
}

fn parse_marker_state(contents: &str) -> Option<i32> {
    contents
        .lines()
        .next()?
        .strip_prefix("abstate=")?
        .parse()
        .ok()
}

/// Why the taskbar was left hidden on purpose ("session-end", "restart"),
/// for the next Bloom to take over. None after a crash or a kill.
fn parse_marker_handover(contents: &str) -> Option<&str> {
    contents
        .lines()
        .find_map(|line| line.strip_prefix("handover="))
        .map(str::trim)
}

/// The marker's path (for the update watcher).
pub fn taskbar_marker() -> Option<PathBuf> {
    TASKBAR_MARKER.get().cloned()
}

/// `--update-watchdog <marker>`: a copy of Bloom outside its install folder,
/// started as the installer updates Bloom. Once a new Bloom has taken the
/// hidden taskbar over (it rewrites the marker), or the marker is gone, it
/// leaves; after 3 minutes without either, it shows the taskbar again.
pub fn run_update_watchdog(marker: PathBuf) {
    let _ = TASKBAR_MARKER.set(marker.clone());
    let started = std::time::Instant::now();
    while started.elapsed() < std::time::Duration::from_secs(180) {
        let Ok(contents) = std::fs::read_to_string(&marker) else {
            return;
        };
        if parse_marker_handover(&contents) != Some("update") {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
    note_crash("No Bloom took the taskbar over after the update: Windows' taskbar is shown");
    for _ in 0..40 {
        restore_taskbar_after_crash();
        if !marker.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    crate::services::set_native_osd_suppressed(false);
    crate::notifications::repair_leftover();
}

/// Whether Windows is signing out or shutting down right now.
pub fn session_ending() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SHUTTINGDOWN};
    unsafe { GetSystemMetrics(SM_SHUTTINGDOWN) != 0 }
}

/// Leaves Explorer's taskbar hidden for the next Bloom: Windows is ending
/// the session (Explorer keeps it in auto-hide, so the next sign-in starts
/// without a taskbar on screen), or Bloom is restarting. Noted in the marker,
/// so the watchdog leaves it too.
pub fn hand_over_taskbar(reason: &str) {
    crate::state::HANDING_OVER.store(true, std::sync::atomic::Ordering::Relaxed);
    let Some(path) = TASKBAR_MARKER.get() else {
        return;
    };
    let Ok(contents) = std::fs::read_to_string(path) else {
        return;
    };
    if parse_marker_pid(&contents) != Some(std::process::id()) {
        return;
    }
    let mut kept: String = contents
        .lines()
        .filter(|line| !line.starts_with("handover=") && !line.starts_with("at="))
        .map(|line| format!("{line}\n"))
        .collect();
    kept.push_str(&format!("handover={reason}\nat={}\n", get_now_ms()));
    let _ = write_marker(path, &kept);
}

fn write_marker(path: &std::path::Path, contents: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = std::fs::File::create(path)?;
    file.write_all(contents.as_bytes())?;
    file.sync_all()
}

/// Makes sure this Bloom is gone within `after`, whatever hangs on its way
/// out (a web view whose process died, Windows' window library): a Bloom that
/// asked to quit or restart never lingers with its windows on screen. On a
/// restart the next Bloom is started here too, unless one already runs.
pub fn exit_fuse(after: std::time::Duration, start_next: bool) {
    let _ = std::thread::Builder::new()
        .name("bloom-exit-fuse".into())
        .spawn(move || {
            std::thread::sleep(after);
            note_crash(&format!(
                "Bloom was still closing after {} s: ended{}",
                after.as_secs(),
                if start_next { " and started again" } else { "" }
            ));
            if start_next && !another_bloom_runs() {
                if let Ok(exe) = std::env::current_exe() {
                    let _ = std::process::Command::new(exe)
                        .arg(crate::startup::AUTOSTART_ARG)
                        .spawn();
                }
            }
            unsafe {
                use windows::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};
                let _ = TerminateProcess(GetCurrentProcess(), 0);
            }
        });
}

/// Another Bloom holds the one-copy lock (this one let go of it to restart).
fn another_bloom_runs() -> bool {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenMutexW, SYNCHRONIZATION_SYNCHRONIZE};
    unsafe {
        match OpenMutexW(
            SYNCHRONIZATION_SYNCHRONIZE,
            false,
            windows::core::w!("BloomSingleInstance"),
        ) {
            Ok(handle) => {
                let _ = CloseHandle(handle);
                true
            }
            Err(_) => false,
        }
    }
}

/// The Bloom before this one (from the marker) is still there: it was
/// closing and got stuck. Given 8 s to finish, then ended, so two Blooms
/// never fight over the taskbar, the tray and the screen's edges. Only a
/// process running this same program is ever ended.
fn end_stale_bloom(pid: u32) {
    use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows::Win32::System::Threading::{
        OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    };
    if pid == 0 || pid == std::process::id() {
        return;
    }
    let same_program = match (
        unsafe { crate::commands::process_image_path(pid) },
        std::env::current_exe(),
    ) {
        (Some(path), Ok(exe)) => path.eq_ignore_ascii_case(&exe.to_string_lossy()),
        _ => false,
    };
    if !same_program {
        return;
    }
    unsafe {
        let Ok(process) = OpenProcess(
            PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE,
            false,
            pid,
        ) else {
            return;
        };
        if WaitForSingleObject(process, 8000) != WAIT_OBJECT_0 {
            note_crash("The Bloom before was still running, stuck closing: ended");
            let _ = TerminateProcess(process, 0);
            let _ = WaitForSingleObject(process, 3000);
        }
        let _ = CloseHandle(process);
    }
}

/// At start, with a marker left by the Bloom before: the taskbar was left
/// hidden on purpose or by a crash. This Bloom takes it over as it is (the
/// user's own auto-hide setting and position come from the marker), instead
/// of showing Windows' taskbar and hiding it again a moment later. False for
/// a marker from an old version without the user's state: then the taskbar is
/// put back first, as before.
pub fn adopt_taskbar_marker() -> bool {
    let Some(path) = TASKBAR_MARKER.get() else {
        return false;
    };
    let Ok(contents) = std::fs::read_to_string(path) else {
        return false;
    };
    if let Some(before) = parse_marker_pid(&contents) {
        end_stale_bloom(before);
    }
    let Some(state) = parse_marker_state(&contents) else {
        return false;
    };
    let primary = parse_marker_rect(&contents, "primary=");
    let secondary = parse_marker_rect(&contents, "secondary=");
    // A position from the screen's edge Bloom parks it at is no place to
    // put it back to.
    let real = |rect: &windows::Win32::Foundation::RECT| rect.left > -9000 && rect.top > -9000;
    let primary = primary.filter(real);
    let secondary = secondary.filter(real);
    ORIGINAL_TASKBAR_STATE.store(state, std::sync::atomic::Ordering::Relaxed);
    if let Ok(mut guard) = ORIGINAL_TRAY_RECT.lock() {
        *guard = primary;
    }
    if let Ok(mut guard) = ORIGINAL_SEC_TRAY_RECT.lock() {
        *guard = secondary;
    }
    if write_marker(
        path,
        &marker_contents(state, std::process::id(), primary, secondary),
    )
    .is_err()
    {
        return false;
    }
    // The watchdog that restores the taskbar if this Bloom dies.
    let _ = start_taskbar_watchdog();
    true
}

fn parse_marker_pid(contents: &str) -> Option<u32> {
    contents
        .lines()
        .find_map(|line| line.strip_prefix("pid=")?.parse().ok())
}

fn parse_marker_rect(contents: &str, key: &str) -> Option<windows::Win32::Foundation::RECT> {
    let value = contents.lines().find_map(|line| line.strip_prefix(key))?;
    let mut parts = value.split(',').map(str::parse::<i32>);
    let rect = windows::Win32::Foundation::RECT {
        left: parts.next()?.ok()?,
        top: parts.next()?.ok()?,
        right: parts.next()?.ok()?,
        bottom: parts.next()?.ok()?,
    };
    parts.next().is_none().then_some(rect)
}

/// Restores the native taskbar after a previous session died with it hidden.
/// The state saved in the marker becomes the original to restore; without it,
/// the current state would be captured instead, and that is Bloom's own
/// auto-hide.
pub fn restore_taskbar_after_crash() {
    let saved = TASKBAR_MARKER
        .get()
        .and_then(|p| std::fs::read_to_string(p).ok());
    if let Some(contents) = saved {
        if let Some(state) = parse_marker_state(&contents) {
            ORIGINAL_TASKBAR_STATE.store(state, std::sync::atomic::Ordering::Relaxed);
        }
        if let Some(rect) = parse_marker_rect(&contents, "primary=") {
            if let Ok(mut guard) = ORIGINAL_TRAY_RECT.lock() {
                *guard = Some(rect);
            }
        }
        if let Some(rect) = parse_marker_rect(&contents, "secondary=") {
            if let Ok(mut guard) = ORIGINAL_SEC_TRAY_RECT.lock() {
                *guard = Some(rect);
            }
        }
    }
    set_taskbar_visibility(true, true);
    // Apps' taskbar progress reaches Explorer's taskbar again.
    crate::taskbar_progress::repair_leftover();
}

pub fn set_taskbar_visibility(visible: bool, always_on_top: bool) -> bool {
    // Delayed AppBar and tray callbacks cannot hide Windows' taskbar after the
    // dock has been disabled or while its tray is in use.
    if !visible
        && (!dock_enabled()
            || crate::state::TRAY_INTERACTION_ACTIVE.load(std::sync::atomic::Ordering::Relaxed))
    {
        return false;
    }
    unsafe {
        use windows::Win32::UI::Shell::{
            SHAppBarMessage, ABM_GETSTATE, ABM_GETTASKBARPOS, ABM_SETSTATE, APPBARDATA,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            FindWindowA, GetWindowRect, IsWindowVisible, ShowWindow, SW_HIDE, SW_SHOW,
        };

        // Startup retries and display/AppBar handlers can still try to hide the
        // taskbar after shutdown restored it, leaving the user without one.
        if !visible && crate::state::SHUTTING_DOWN.load(std::sync::atomic::Ordering::Relaxed) {
            return false;
        }

        let secondary_tray_class =
            windows::core::PCSTR(c"Shell_SecondaryTrayWnd".as_ptr() as *const u8);
        // Explorer's, not Bloom's tray host window of the same class.
        let Some(tray_hwnd) = crate::tray_host::explorer_taskbar() else {
            return false;
        };
        let secondary_tray = FindWindowA(secondary_tray_class, windows::core::PCSTR::null()).ok();

        // Legacy crash markers did not save the original window rectangle.
        // Explorer's AppBar position can still recover it after Bloom moved the
        // taskbar window off-screen.
        if visible {
            if let Ok(mut guard) = ORIGINAL_TRAY_RECT.lock() {
                if guard.is_none() {
                    let mut position = APPBARDATA {
                        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
                        hWnd: tray_hwnd,
                        ..Default::default()
                    };
                    if SHAppBarMessage(ABM_GETTASKBARPOS, &mut position) != 0
                        && position.rc.right > position.rc.left
                        && position.rc.bottom > position.rc.top
                        && position.rc.left > -9000
                        && position.rc.top > -9000
                    {
                        *guard = Some(position.rc);
                    }
                }
            }
        }

        if !visible {
            if let Ok(mut guard) = ORIGINAL_TRAY_RECT.lock() {
                if guard.is_none() {
                    let mut rect = windows::Win32::Foundation::RECT::default();
                    if GetWindowRect(tray_hwnd, &mut rect).is_ok() {
                        *guard = Some(rect);
                    }
                }
            }
            if let Some(hwnd) = secondary_tray {
                if let Ok(mut guard) = ORIGINAL_SEC_TRAY_RECT.lock() {
                    if guard.is_none() {
                        let mut rect = windows::Win32::Foundation::RECT::default();
                        if GetWindowRect(hwnd, &mut rect).is_ok() {
                            *guard = Some(rect);
                        }
                    }
                }
            }
        }

        // Save original taskbar state before modifying
        if ORIGINAL_TASKBAR_STATE.load(std::sync::atomic::Ordering::Relaxed) == -1 {
            let mut get_abd = APPBARDATA {
                cbSize: std::mem::size_of::<APPBARDATA>() as u32,
                hWnd: tray_hwnd,
                ..Default::default()
            };
            let original_state = SHAppBarMessage(ABM_GETSTATE, &mut get_abd);
            ORIGINAL_TASKBAR_STATE
                .store(original_state as i32, std::sync::atomic::Ordering::Relaxed);
        }

        // Persist the original state and placement before hiding. The watchdog
        // restores it if this process is force-killed, and startup is a fallback.
        // Written after the original state is known, so the marker can carry it.
        if !visible {
            if start_taskbar_watchdog().is_err() {
                return false;
            }
            let Some(p) = TASKBAR_MARKER.get() else {
                return false;
            };
            if p.exists() {
                if std::fs::read_to_string(p)
                    .ok()
                    .and_then(|contents| parse_marker_pid(&contents))
                    != Some(std::process::id())
                {
                    return false;
                }
            } else {
                use std::io::Write;
                let original = ORIGINAL_TASKBAR_STATE.load(std::sync::atomic::Ordering::Relaxed);
                let primary = ORIGINAL_TRAY_RECT.lock().ok().and_then(|guard| *guard);
                let secondary = ORIGINAL_SEC_TRAY_RECT.lock().ok().and_then(|guard| *guard);
                let written = std::fs::File::create(p).and_then(|mut file| {
                    file.write_all(
                        marker_contents(original, std::process::id(), primary, secondary)
                            .as_bytes(),
                    )?;
                    file.sync_all()
                });
                if written.is_err() {
                    return false;
                }
            }
        }

        let state_val = if visible {
            let orig = ORIGINAL_TASKBAR_STATE.load(std::sync::atomic::Ordering::Relaxed);
            if orig != -1 {
                orig as isize
            } else {
                if always_on_top {
                    2
                } else {
                    1
                }
            }
        } else {
            1 // Force Auto-hide when hiding
        };

        // 1. Set the taskbar state (Auto-hide or Always-on-top)
        let mut abd = APPBARDATA {
            cbSize: std::mem::size_of::<APPBARDATA>() as u32,
            hWnd: tray_hwnd,
            lParam: windows::Win32::Foundation::LPARAM(state_val),
            ..Default::default()
        };
        SHAppBarMessage(ABM_SETSTATE, &mut abd);

        // 2. Control visibility of the primary taskbar
        let mut primary_positioned = true;
        {
            use windows::Win32::UI::WindowsAndMessaging::{
                SetWindowPos, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
            };
            if visible {
                // Also reverts a ghost left by open_system_tray if the user quit
                // before the tray thread cleaned up.
                set_taskbar_ghost(tray_hwnd, false);
                if let Ok(guard) = ORIGINAL_TRAY_RECT.lock() {
                    if let Some(rect) = *guard {
                        primary_positioned = SetWindowPos(
                            tray_hwnd,
                            None,
                            rect.left,
                            rect.top,
                            0,
                            0,
                            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                        )
                        .is_ok();
                    }
                }
                let _ = ShowWindow(tray_hwnd, SW_SHOW);
            } else {
                let has_rect = ORIGINAL_TRAY_RECT
                    .lock()
                    .map(|g| g.is_some())
                    .unwrap_or(false);
                if !has_rect {
                    let mut rect = windows::Win32::Foundation::RECT::default();
                    let _ = GetWindowRect(tray_hwnd, &mut rect);
                    if let Ok(mut guard) = ORIGINAL_TRAY_RECT.lock() {
                        *guard = Some(rect);
                    }
                }
                set_taskbar_ghost(tray_hwnd, true);
                let _ = ShowWindow(tray_hwnd, SW_HIDE);
                // Move it far off-screen to prevent any "thin line" artifacts or flashes
                let _ = SetWindowPos(
                    tray_hwnd,
                    None,
                    -10000,
                    -10000,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                );
            }
        }

        // 3. Control visibility of secondary taskbars (multi-monitor)
        let mut secondary_positioned = true;
        if let Some(secondary_tray_hwnd) = secondary_tray {
            use windows::Win32::UI::WindowsAndMessaging::{
                SetWindowPos, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
            };
            if visible {
                set_taskbar_ghost(secondary_tray_hwnd, false);
                if let Ok(guard) = ORIGINAL_SEC_TRAY_RECT.lock() {
                    if let Some(rect) = *guard {
                        secondary_positioned = SetWindowPos(
                            secondary_tray_hwnd,
                            None,
                            rect.left,
                            rect.top,
                            0,
                            0,
                            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                        )
                        .is_ok();
                    }
                }
                let _ = ShowWindow(secondary_tray_hwnd, SW_SHOW);
            } else {
                let has_sec_rect = ORIGINAL_SEC_TRAY_RECT
                    .lock()
                    .map(|g| g.is_some())
                    .unwrap_or(false);
                if !has_sec_rect {
                    let mut rect = windows::Win32::Foundation::RECT::default();
                    let _ = GetWindowRect(secondary_tray_hwnd, &mut rect);
                    if let Ok(mut guard) = ORIGINAL_SEC_TRAY_RECT.lock() {
                        *guard = Some(rect);
                    }
                }
                set_taskbar_ghost(secondary_tray_hwnd, true);
                let _ = ShowWindow(secondary_tray_hwnd, SW_HIDE);
                let _ = SetWindowPos(
                    secondary_tray_hwnd,
                    None,
                    -10000,
                    -10000,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                );
            }
        }
        let on_screen = |hwnd| {
            let mut rect = windows::Win32::Foundation::RECT::default();
            GetWindowRect(hwnd, &mut rect).is_ok() && rect.left > -9000 && rect.top > -9000
        };
        let primary_matches = primary_positioned
            && IsWindowVisible(tray_hwnd).as_bool() == visible
            && (!visible || on_screen(tray_hwnd));
        let secondary_matches = secondary_positioned
            && secondary_tray.is_none_or(|hwnd| {
                IsWindowVisible(hwnd).as_bool() == visible && (!visible || on_screen(hwnd))
            });
        if visible && primary_matches && secondary_matches {
            if let Some(p) = TASKBAR_MARKER.get() {
                if p.exists() && std::fs::remove_file(p).is_err() {
                    return false;
                }
            }
        }
        primary_matches && secondary_matches
    }
}

/// This user's SID ("S-1-5-21-..."): the name of their folder in each
/// drive's `$Recycle.Bin`, and who the startup task is for.
pub fn current_user_sid() -> Option<String> {
    use windows::Win32::Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL};
    use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).ok()?;
        let mut size = 0u32;
        let _ = GetTokenInformation(token, TokenUser, None, 0, &mut size);
        let mut buffer = vec![0u8; size.max(64) as usize];
        let read = GetTokenInformation(
            token,
            TokenUser,
            Some(buffer.as_mut_ptr() as *mut _),
            buffer.len() as u32,
            &mut size,
        );
        let _ = CloseHandle(token);
        read.ok()?;
        let user = &*(buffer.as_ptr() as *const TOKEN_USER);
        let mut text = windows::core::PWSTR::null();
        ConvertSidToStringSidW(user.User.Sid, &mut text).ok()?;
        let sid = text.to_string().ok();
        let _ = LocalFree(Some(HLOCAL(text.0 as *mut _)));
        sid
    }
}

/// Puts Windows back as it was before Bloom, with no Bloom running (the
/// uninstaller's `--restore-windows`): the taskbar with its own auto-hide
/// setting and position from the crash marker when one is left, else just
/// visible and opaque again; Windows' volume and brightness pop-ups; and its
/// notification pop-ups.
pub fn restore_windows_now() {
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsWindowVisible};
    if TASKBAR_MARKER.get().is_none() {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let marker = PathBuf::from(appdata)
                .join(crate::data_folders::IDENTIFIER)
                .join("taskbar_hidden.flag");
            let _ = TASKBAR_MARKER.set(marker);
        }
    }
    if taskbar_marker_exists() {
        // Explorer may be busy right after Bloom quit; try for a few seconds.
        for _ in 0..20 {
            restore_taskbar_after_crash();
            if !taskbar_marker_exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
    } else if let Some(tray) = crate::tray_host::explorer_taskbar() {
        unsafe {
            let mut rect = windows::Win32::Foundation::RECT::default();
            let parked =
                GetWindowRect(tray, &mut rect).is_ok() && (rect.left <= -9000 || rect.top <= -9000);
            if !IsWindowVisible(tray).as_bool() || parked {
                set_taskbar_visibility(true, true);
            } else {
                set_taskbar_ghost(tray, false);
            }
        }
    }
    crate::services::set_native_osd_suppressed(false);
    crate::notifications::repair_leftover();
}

/// Makes a taskbar window fully transparent and click-through, or reverts it.
///
/// While the dock replaces it, the taskbar is kept in auto-hide and hidden, but
/// Explorer still slides it back in when the cursor touches the screen edge or
/// the Windows key is pressed. The hide hook only reacts after Explorer has
/// already drawn it, so the reveal flashes on screen. A ghosted taskbar draws
/// nothing and passes clicks through, so those reveals are never seen.
unsafe fn set_taskbar_ghost(hwnd: HWND, ghost: bool) {
    use windows::Win32::Foundation::COLORREF;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongA, SetLayeredWindowAttributes, SetWindowLongA, GWL_EXSTYLE, LWA_ALPHA,
        WS_EX_LAYERED, WS_EX_TRANSPARENT,
    };
    let flags = WS_EX_LAYERED.0 as i32 | WS_EX_TRANSPARENT.0 as i32;
    let ex = GetWindowLongA(hwnd, GWL_EXSTYLE);
    if ghost {
        if ex & flags != flags {
            let _ = SetWindowLongA(hwnd, GWL_EXSTYLE, ex | flags);
        }
        let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 0, LWA_ALPHA);
    } else if ex & flags != 0 {
        // Opaque first: alpha can only be set while the window is still layered.
        let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA);
        let _ = SetWindowLongA(hwnd, GWL_EXSTYLE, ex & !flags);
    }
}

/// Extracts the icon a shortcut declares for itself (`IShellLinkW::GetIconLocation`).
///
/// This is how Firefox web apps and user-customized shortcuts store their icon.
/// Returns only real image files (`.ico`, `.png`, ...). Icon references into
/// executables/DLLs are ignored so the regular target-based extraction is used
/// instead (it yields a better icon than the file's first resource).
pub fn get_shortcut_icon_location(path: &str) -> Option<String> {
    unsafe {
        let shell_link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_ALL).ok()?;
        let persist_file: IPersistFile = shell_link.cast().ok()?;
        let wide_path: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
        persist_file
            .Load(
                windows::core::PCWSTR(wide_path.as_ptr()),
                windows::Win32::System::Com::STGM(0),
            )
            .ok()?;

        let mut buffer = [0u16; 512];
        let mut index = 0i32;
        shell_link.GetIconLocation(&mut buffer, &mut index).ok()?;

        let raw = String::from_utf16_lossy(&buffer)
            .trim_matches(char::from(0))
            .trim()
            .to_string();
        if raw.is_empty() {
            return None;
        }

        let location = expand_env_vars(&raw);
        let ext = std::path::Path::new(&location)
            .extension()?
            .to_str()?
            .to_lowercase();
        if !matches!(
            ext.as_str(),
            "ico" | "png" | "jpg" | "jpeg" | "bmp" | "webp" | "gif"
        ) {
            return None;
        }
        if !std::path::Path::new(&location).exists() {
            return None;
        }
        Some(location)
    }
}

/// Expands `%VAR%` references using the current process environment.
pub fn expand_env_vars(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find('%') {
        result.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        if let Some(end) = after.find('%') {
            let name = &after[..end];
            if !name.is_empty() && !name.contains(' ') {
                match std::env::var(name) {
                    Ok(value) => result.push_str(&value),
                    Err(_) => {
                        result.push('%');
                        result.push_str(name);
                        result.push('%');
                    }
                }
            } else {
                result.push('%');
                result.push_str(name);
                result.push('%');
            }
            rest = &after[end + 1..];
        } else {
            result.push_str(&rest[start..]);
            rest = "";
            break;
        }
    }
    result.push_str(rest);
    result
}

/// Reads an image file (PNG/ICO/etc.) and returns it as a base64 PNG data URI.
pub fn image_file_to_base64(path: &str) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    if bytes.len() > 8 * 1024 * 1024 {
        return None;
    }

    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        use base64::Engine;
        return Some(format!(
            "data:image/png;base64,{}",
            general_purpose::STANDARD.encode(&bytes)
        ));
    }

    let img = image::load_from_memory(&bytes).ok()?;
    let mut png: Vec<u8> = Vec::new();
    img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
        .ok()?;
    use base64::Engine;
    Some(format!(
        "data:image/png;base64,{}",
        general_purpose::STANDARD.encode(&png)
    ))
}

/// True when the window's client area covers its monitor and it is not a
/// standard (captioned) maximized window — i.e. a real fullscreen window.
pub fn is_window_fullscreen(hwnd: HWND) -> bool {
    unsafe {
        use windows::Win32::Foundation::{POINT, RECT};
        use windows::Win32::Graphics::Gdi::{
            ClientToScreen, GetMonitorInfoA, MonitorFromWindow, MONITORINFO,
            MONITOR_DEFAULTTONEAREST,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            GetClientRect, GetWindowLongW, IsZoomed, GWL_STYLE, WS_CAPTION, WS_MAXIMIZE,
        };

        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if monitor.is_invalid() {
            return false;
        }
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoA(monitor, &mut info).as_bool() {
            return false;
        }
        let screen = info.rcMonitor;

        let mut client = RECT::default();
        if GetClientRect(hwnd, &mut client).is_err() {
            return false;
        }
        let mut top_left = POINT {
            x: client.left,
            y: client.top,
        };
        let mut bottom_right = POINT {
            x: client.right,
            y: client.bottom,
        };
        let _ = ClientToScreen(hwnd, &mut top_left);
        let _ = ClientToScreen(hwnd, &mut bottom_right);

        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        let is_maximized_standard = (IsZoomed(hwnd).as_bool() || (style & WS_MAXIMIZE.0) != 0)
            && (style & WS_CAPTION.0) != 0;

        let client_fullscreen = top_left.x <= screen.left
            && top_left.y <= screen.top
            && bottom_right.x >= screen.right
            && bottom_right.y >= screen.bottom;
        client_fullscreen && !is_maximized_standard
    }
}

/// Resolves a bare executable name (e.g. `notepad.exe`, `msedge`, `wt.exe`) to a
/// full path, using the same mechanisms Windows uses: the registry `App Paths`
/// registration, then the standard executable search path, then a few well-known
/// install locations for apps that register in neither.
///
/// This matters for default pins: on Windows 11 `notepad.exe` resolves through
/// App Paths to the Store Notepad package, whose icon comes from the package
/// manifest rather than the stale stub in System32.
pub fn resolve_executable_path(name: &str) -> Option<String> {
    let trimmed = name.trim().trim_matches('"');
    if trimmed.is_empty() || trimmed.contains('\\') || trimmed.contains('/') {
        return None;
    }

    let file = if trimmed.to_lowercase().ends_with(".exe") {
        trimmed.to_string()
    } else {
        format!("{}.exe", trimmed)
    };

    if let Some(path) = app_paths_lookup(&file) {
        if std::path::Path::new(&path).exists() {
            return Some(path);
        }
    }
    if let Some(path) = search_system_path(&file) {
        return Some(path);
    }
    known_install_location(&file)
}

/// Reads `HKCU`/`HKLM\Software\Microsoft\Windows\CurrentVersion\App Paths\<file>`.
fn app_paths_lookup(file: &str) -> Option<String> {
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
        KEY_READ,
    };

    unsafe {
        let subkey: Vec<u16> = format!(
            "Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{}",
            file
        )
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();

        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            let mut key = HKEY::default();
            if RegOpenKeyExW(
                root,
                windows::core::PCWSTR(subkey.as_ptr()),
                None,
                KEY_READ,
                &mut key,
            )
            .0 != 0
            {
                continue;
            }

            let mut buffer = [0u16; 1024];
            let mut size = (buffer.len() * 2) as u32;
            let status = RegQueryValueExW(
                key,
                windows::core::PCWSTR::null(),
                None,
                None,
                Some(buffer.as_mut_ptr() as *mut u8),
                Some(&mut size),
            );
            let _ = RegCloseKey(key);
            if status.0 != 0 {
                continue;
            }

            let value = String::from_utf16_lossy(&buffer[..(size as usize / 2).min(buffer.len())]);
            let value = value
                .trim_matches(char::from(0))
                .trim()
                .trim_matches('"')
                .to_string();
            if !value.is_empty() {
                return Some(value);
            }
        }
        None
    }
}

/// Standard executable search (PATH, System32, Windows, ...).
fn search_system_path(file: &str) -> Option<String> {
    use windows::Win32::Storage::FileSystem::SearchPathW;

    unsafe {
        let wide: Vec<u16> = file.encode_utf16().chain(std::iter::once(0)).collect();
        let mut buffer = vec![0u16; 32768];
        let len = SearchPathW(
            None,
            windows::core::PCWSTR(wide.as_ptr()),
            windows::core::PCWSTR::null(),
            Some(&mut buffer),
            None,
        );
        if len == 0 || len as usize >= buffer.len() {
            return None;
        }

        let path = String::from_utf16_lossy(&buffer[..len as usize]);
        if std::path::Path::new(&path).exists() {
            Some(path)
        } else {
            None
        }
    }
}

/// Last resort for apps that are neither registered in App Paths nor on PATH.
fn known_install_location(file: &str) -> Option<String> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let home = std::env::var("USERPROFILE").unwrap_or_default();

    let candidates: Vec<String> = match file.to_lowercase().as_str() {
        "code.exe" | "code-insiders.exe" => vec![
            format!(
                "{}\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
                home
            ),
            format!("{}\\Programs\\Microsoft VS Code\\Code.exe", local),
            "C:\\Program Files\\Microsoft VS Code\\Code.exe".into(),
            "C:\\Program Files (x86)\\Microsoft VS Code\\Code.exe".into(),
        ],
        "msedge.exe" => vec![
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe".into(),
            "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe".into(),
            format!("{}\\Microsoft\\Edge\\Application\\msedge.exe", local),
        ],
        "notepad.exe" => vec![
            "C:\\Windows\\System32\\notepad.exe".into(),
            "C:\\Windows\\notepad.exe".into(),
        ],
        "explorer.exe" => vec!["C:\\Windows\\explorer.exe".into()],
        _ => Vec::new(),
    };

    candidates
        .into_iter()
        .find(|c| std::path::Path::new(c).exists())
}

/// Reads the `System.AppUserModel.ID` shell property of a window.
///
/// This is the same identity the taskbar uses to group windows: for Store/UWP
/// apps it is the package AppUserModelID, for installed browser web apps it is
/// the browser's web app id. Unlike the process command line it is always
/// available on the window itself.
pub fn get_window_app_user_model_id(hwnd: HWND) -> Option<String> {
    unsafe {
        use windows::Win32::Foundation::PROPERTYKEY;
        use windows::Win32::System::Com::StructuredStorage::{
            PropVariantClear, PropVariantToStringAlloc,
        };
        use windows::Win32::UI::Shell::PropertiesSystem::{
            IPropertyStore, SHGetPropertyStoreForWindow,
        };

        const PKEY_APP_USER_MODEL_ID: PROPERTYKEY = PROPERTYKEY {
            fmtid: windows::core::GUID {
                data1: 0x9F4C2855,
                data2: 0x9F79,
                data3: 0x4B39,
                data4: [0xA8, 0xD0, 0xE1, 0xD4, 0x2D, 0xE1, 0xD5, 0xF3],
            },
            pid: 5,
        };

        let store: IPropertyStore = SHGetPropertyStoreForWindow(hwnd).ok()?;
        let mut prop = store.GetValue(&PKEY_APP_USER_MODEL_ID).ok()?;
        let result = PropVariantToStringAlloc(&prop)
            .ok()
            .map(|pwstr| String::from_utf16_lossy(pwstr.as_wide()).trim().to_string());
        let _ = PropVariantClear(&mut prop);
        result.filter(|s| !s.is_empty())
    }
}

pub unsafe fn icon_to_base64(hicon: HICON) -> Option<String> {
    let factory: IWICImagingFactory =
        CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).ok()?;
    let bitmap = factory.CreateBitmapFromHICON(hicon).ok()?;
    wic_bitmap_to_base64(&factory, &bitmap)
}

/// Encodes an `HBITMAP` (as returned by `IShellItemImageFactory::GetImage`) to a base64 PNG.
pub unsafe fn hbitmap_to_base64(hbitmap: windows::Win32::Graphics::Gdi::HBITMAP) -> Option<String> {
    let factory: IWICImagingFactory =
        CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).ok()?;
    let bitmap = factory
        .CreateBitmapFromHBITMAP(
            hbitmap,
            windows::Win32::Graphics::Gdi::HPALETTE::default(),
            windows::Win32::Graphics::Imaging::WICBitmapUsePremultipliedAlpha,
        )
        .ok()?;
    wic_bitmap_to_base64(&factory, &bitmap)
}

unsafe fn wic_bitmap_to_base64(
    factory: &IWICImagingFactory,
    bitmap: &windows::Win32::Graphics::Imaging::IWICBitmapSource,
) -> Option<String> {
    let stream = CreateStreamOnHGlobal(HGLOBAL(std::ptr::null_mut()), true).ok()?;
    let encoder = factory
        .CreateEncoder(&GUID_ContainerFormatPng, std::ptr::null())
        .ok()?;
    encoder.Initialize(&stream, WICBitmapEncoderNoCache).ok()?;

    let mut frame = None;
    encoder
        .CreateNewFrame(&mut frame, std::ptr::null_mut())
        .ok()?;
    let frame = frame?;
    frame.Initialize(None).ok()?;

    let (mut width, mut height) = (0u32, 0u32);
    bitmap.GetSize(&mut width, &mut height).ok()?;
    frame.SetSize(width, height).ok()?;

    let mut format = GUID_WICPixelFormat32bppPBGRA;
    frame.SetPixelFormat(&mut format).ok()?;

    frame.WriteSource(bitmap, std::ptr::null()).ok()?;
    frame.Commit().ok()?;
    encoder.Commit().ok()?;

    let hglobal = GetHGlobalFromStream(&stream).ok()?;
    let ptr = windows::Win32::System::Memory::GlobalLock(hglobal);
    let size = windows::Win32::System::Memory::GlobalSize(hglobal);

    let data = std::slice::from_raw_parts(ptr as *const u8, size);
    let base64_str = general_purpose::STANDARD.encode(data);

    let _ = windows::Win32::System::Memory::GlobalUnlock(hglobal);

    Some(format!("data:image/png;base64,{}", base64_str))
}

pub fn get_now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

/// Load settings.json into the in-memory cache. Call once at startup.
pub fn init_settings_cache(app: &tauri::AppHandle) {
    use crate::state::SETTINGS_CACHE;
    use tauri::Manager;
    let cache =
        SETTINGS_CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Some(path) = app
        .path()
        .app_config_dir()
        .ok()
        .map(|p| p.join("settings.json"))
    {
        if let Ok(content) = std::fs::read_to_string(path) {
            if let Ok(settings) = serde_json::from_str::<
                std::collections::HashMap<String, serde_json::Value>,
            >(&content)
            {
                if let Ok(mut cache) = cache.lock() {
                    *cache = settings;
                }
            }
        }
    }
}

/// Replace the entire settings cache (used by save_setting and the file watcher).
///
/// Uses `get_or_init` rather than `get().unwrap()`: a webview can invoke
/// `save_setting` before the setup hook has initialized the cache, and a panic
/// on the main thread inside a WebView2 callback cannot unwind, which aborts
/// the process.
pub fn replace_settings_cache(new_settings: std::collections::HashMap<String, serde_json::Value>) {
    let cache = crate::state::SETTINGS_CACHE
        .get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Ok(mut cache) = cache.lock() {
        *cache = new_settings;
    }
}

fn read_scale(app: &tauri::AppHandle, key: &str) -> f64 {
    get_setting_str(app, key)
        .or_else(|| get_setting_str(app, "bloom-scale"))
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|scale| scale.is_finite() && *scale > 0.0)
        .unwrap_or(1.0)
}

/// The notch's size (Settings > Appearance > Notch Size), which the volume and
/// brightness pop-ups follow. Falls back to the shared size older versions had.
pub fn get_notch_scale(app: &tauri::AppHandle) -> f64 {
    read_scale(app, "bloom-notch-scale")
}

/// The dock's size (Settings > Appearance > Dock Size).
pub fn get_dock_scale(app: &tauri::AppHandle) -> f64 {
    read_scale(app, "bloom-dock-scale")
}

/// True for a setting that changes the notch's or the dock's size.
pub fn is_scale_key(key: &str) -> bool {
    matches!(
        key,
        "bloom-scale" | "bloom-notch-scale" | "bloom-dock-scale"
    )
}

/// Read any string value from the settings cache. Returns None if the key is absent.
pub fn get_setting_str(_app: &tauri::AppHandle, key: &str) -> Option<String> {
    let cache = crate::state::SETTINGS_CACHE.get()?;
    let guard = cache.lock().ok()?;
    guard.get(key)?.as_str().map(|s| s.to_string())
}

fn dock_setting_enabled(value: Option<&serde_json::Value>) -> bool {
    value.is_none_or(|value| value.as_str() == Some("true"))
}

/// An absent setting uses the fresh-install default; any explicit value other
/// than the string "true" leaves Windows' taskbar in charge.
pub fn dock_enabled() -> bool {
    crate::state::SETTINGS_CACHE.get().is_none_or(|cache| {
        cache
            .lock()
            .map(|settings| dock_setting_enabled(settings.get("bloom-dock-enabled")))
            .unwrap_or(false)
    })
}

/// Re-assert HWND_TOPMOST without activating the window.
///
/// Tauri's `set_always_on_top(true)` calls `SetWindowPos(HWND_TOPMOST)` without
/// `SWP_NOACTIVATE`, which causes Windows to send `WM_ACTIVATE` to the WebView2 window.
/// This activation message makes the WebView compositor briefly blank/hide the window,
/// and can also strip the `WS_EX_NOACTIVATE` extended style.
///
/// This helper uses the raw Win32 call with the correct flags and re-stamps
/// `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW` to prevent both problems.
pub fn re_assert_topmost(hwnd: HWND) {
    unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST,
            SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSENDCHANGING, SWP_NOSIZE, WS_EX_NOACTIVATE,
            WS_EX_TOOLWINDOW,
        };
        // Set topmost without activating or notifying the window
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOSENDCHANGING,
        );
        // Re-stamp NOACTIVATE + TOOLWINDOW — HWND_TOPMOST can cause these to be reset
        // by the shell on some Windows builds
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as usize;
        let new_ex = ex | WS_EX_NOACTIVATE.0 as usize | WS_EX_TOOLWINDOW.0 as usize;
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_ex as isize);
    }
    // A tray icon's menu opened from the notch stays in front of it.
    crate::tray_host::raise_open_menus();
}

#[cfg(test)]
mod tests {
    use super::{
        expand_env_vars, marker_contents, parse_marker_handover, parse_marker_pid,
        parse_marker_rect, parse_marker_state,
    };

    #[test]
    fn a_handed_over_marker_keeps_the_original_state() {
        let marker = format!(
            "{}handover=session-end\nat=1\n",
            marker_contents(3, 42, None, None)
        );
        assert_eq!(parse_marker_state(&marker), Some(3));
        assert_eq!(parse_marker_pid(&marker), Some(42));
        assert_eq!(parse_marker_handover(&marker), Some("session-end"));
        assert_eq!(
            parse_marker_handover(&marker_contents(0, 1, None, None)),
            None
        );
    }

    #[test]
    fn taskbar_marker_round_trips_the_original_state() {
        for state in [0, 1, 2, 3] {
            let rect = windows::Win32::Foundation::RECT {
                left: 12,
                top: 34,
                right: 1234,
                bottom: 56,
            };
            let contents = marker_contents(state, 1234, Some(rect), None);
            assert_eq!(parse_marker_state(&contents), Some(state));
            assert_eq!(parse_marker_pid(&contents), Some(1234));
            assert_eq!(parse_marker_rect(&contents, "primary="), Some(rect));
        }
    }

    #[test]
    fn legacy_and_damaged_markers_carry_no_state() {
        // Older versions wrote a bare "1": it must not be read as auto-hide.
        assert_eq!(parse_marker_state("1"), None);
        assert_eq!(parse_marker_state(""), None);
        assert_eq!(parse_marker_state("abstate="), None);
        assert_eq!(parse_marker_state("abstate=x"), None);
        assert_eq!(parse_marker_state("abstate=2\r\n"), Some(2));
        assert_eq!(parse_marker_pid("abstate=2\r\n"), None);
        assert_eq!(parse_marker_rect("primary=1,2,3", "primary="), None);
    }

    #[test]
    fn env_expansion() {
        let out = expand_env_vars("%SystemRoot%\\System32");
        assert!(out.to_lowercase().ends_with("\\system32"), "got {out}");
        assert!(!out.contains('%'), "got {out}");

        // Unknown variables stay verbatim
        assert_eq!(
            expand_env_vars("%BLOOM_NOT_A_REAL_VAR%\\x"),
            "%BLOOM_NOT_A_REAL_VAR%\\x"
        );

        // Unclosed percent is left alone
        assert_eq!(expand_env_vars("50% done"), "50% done");

        // Plain paths are untouched
        assert_eq!(expand_env_vars("C:\\plain\\path"), "C:\\plain\\path");
    }

    #[test]
    fn bare_executable_resolution() {
        use super::resolve_executable_path;

        for name in ["notepad", "notepad.exe", "msedge"] {
            let path =
                resolve_executable_path(name).unwrap_or_else(|| panic!("{name} did not resolve"));
            assert!(
                std::path::Path::new(&path).exists(),
                "{name} -> {path} does not exist"
            );
            assert!(path.to_lowercase().ends_with(".exe"), "{name} -> {path}");
        }

        // Already-qualified paths and nonsense are not resolved
        assert_eq!(resolve_executable_path("C:\\Windows\\notepad.exe"), None);
        assert_eq!(
            resolve_executable_path("bloom-definitely-not-installed"),
            None
        );
        assert_eq!(resolve_executable_path(""), None);
    }

    #[test]
    fn replace_settings_cache_before_init_does_not_panic() {
        use super::replace_settings_cache;
        use crate::state::SETTINGS_CACHE;

        // Mirrors a webview invoking save_setting before the setup hook has
        // initialized the cache.
        let mut settings = std::collections::HashMap::new();
        settings.insert("bloom-test".to_string(), serde_json::json!("true"));
        replace_settings_cache(settings);

        let cache = SETTINGS_CACHE.get().expect("cache initialized");
        let guard = cache.lock().expect("cache lock");
        assert_eq!(
            guard.get("bloom-test").and_then(|value| value.as_str()),
            Some("true")
        );
    }

    #[test]
    fn dock_setting_defaults_on_but_rejects_explicit_invalid_values() {
        use super::dock_setting_enabled;

        assert!(dock_setting_enabled(None));
        assert!(dock_setting_enabled(Some(&serde_json::json!("true"))));
        assert!(!dock_setting_enabled(Some(&serde_json::json!("false"))));
        assert!(!dock_setting_enabled(Some(&serde_json::json!("invalid"))));
        assert!(!dock_setting_enabled(Some(&serde_json::json!(true))));
    }
}
