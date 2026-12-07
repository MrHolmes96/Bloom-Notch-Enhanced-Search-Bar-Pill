//! Keep awake and the sleep timer, as Awake PC does it, from the notch's and
//! the dock's Awake widgets.
//!
//! Keep awake: Bloom asks Windows not to sleep for being idle, and, when
//! asked, not to turn the screen off either, until it's turned off or for a
//! set time. The request is held by a thread of its own (Windows ties it to
//! the thread that made it) and ends with it, or with Bloom. It covers being
//! idle only: closing the lid or pressing the power button still does what's
//! set in Windows.
//!
//! The sleep timer: after a set time the PC sleeps, shuts down, locks, or
//! turns only the screen off (Screen Off, `black_screen.rs`).
//!
//! Both are kept in `awake.json` (Bloom's data folder), so a Bloom restart
//! keeps them; what ran out while Bloom wasn't running is dropped, and a
//! timer that came due then doesn't act after the fact.

use std::os::windows::process::CommandExt;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/// Keeping awake: until when (ms since 1970; none: until turned off), the
/// screen too, a preset's name if one set it, and when it began.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Keep {
    pub until: Option<u64>,
    pub display: bool,
    pub label: Option<String>,
    pub started: u64,
}

/// The sleep timer: when (ms since 1970), what then ("sleep", "shutdown",
/// "lock", "screen"), a preset's name if one set it, when it was set.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Timer {
    pub at: u64,
    pub action: String,
    pub label: Option<String>,
    pub started: u64,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug, Default)]
pub struct AwakeState {
    pub keep: Option<Keep>,
    pub timer: Option<Timer>,
}

static STATE: Mutex<AwakeState> = Mutex::new(AwakeState {
    keep: None,
    timer: None,
});
static APP: OnceLock<AppHandle> = OnceLock::new();

const ACTIONS: [&str; 4] = ["sleep", "shutdown", "lock", "screen"];

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn file() -> Option<std::path::PathBuf> {
    crate::tray_host::config_dir().map(|dir| dir.join("awake.json"))
}

/// Kept, and said to the notch and the dock.
fn changed(state: &AwakeState) {
    if let Some(path) = file() {
        if let Ok(text) = serde_json::to_string(state) {
            let _ = std::fs::write(path, text);
        }
    }
    if let Some(app) = APP.get() {
        let _ = app.emit_to("main", "awake-changed", state.clone());
        let _ = app.emit_to("dock", "awake-changed", state.clone());
    }
}

fn update(f: impl FnOnce(&mut AwakeState)) -> AwakeState {
    let state = {
        let Ok(mut state) = STATE.lock() else {
            return AwakeState::default();
        };
        f(&mut state);
        state.clone()
    };
    changed(&state);
    state
}

/// Starts the thread that holds the request and runs the timer, with what
/// was kept from before.
pub fn start(app: AppHandle) {
    let _ = APP.set(app);
    let now = now_ms();
    let mut kept: AwakeState = file()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if kept
        .keep
        .as_ref()
        .is_some_and(|k| k.until.is_some_and(|u| u <= now))
    {
        kept.keep = None;
    }
    if kept.timer.as_ref().is_some_and(|t| t.at <= now) {
        kept.timer = None;
    }
    if let Ok(mut state) = STATE.lock() {
        *state = kept;
    }
    let _ = std::thread::Builder::new()
        .name("bloom-awake".into())
        .spawn(run);
}

fn run() {
    use windows::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
        EXECUTION_STATE,
    };
    let mut held = EXECUTION_STATE(0);
    loop {
        if crate::state::SHUTTING_DOWN.load(std::sync::atomic::Ordering::Relaxed) {
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
            return;
        }
        let now = now_ms();
        let state = STATE.lock().map(|s| s.clone()).unwrap_or_default();
        // Ran out: off, and said.
        if state
            .keep
            .as_ref()
            .is_some_and(|k| k.until.is_some_and(|u| u <= now))
        {
            update(|s| s.keep = None);
            continue;
        }
        if let Some(timer) = state.timer.as_ref().filter(|t| t.at <= now) {
            let action = timer.action.clone();
            update(|s| s.timer = None);
            act(&action);
            continue;
        }
        let wanted = match &state.keep {
            Some(keep) if keep.display => ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED,
            Some(_) => ES_SYSTEM_REQUIRED,
            None => EXECUTION_STATE(0),
        };
        if wanted != held {
            unsafe { SetThreadExecutionState(ES_CONTINUOUS | wanted) };
            held = wanted;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

/// The sleep timer's action, now.
fn act(action: &str) {
    match action {
        "sleep" => unsafe {
            // Windows lets an app sleep the PC once it takes the shutdown
            // privilege every signed-in user has.
            allow_shutdown();
            let _ = windows::Win32::System::Power::SetSuspendState(false, false, false);
        },
        "shutdown" => {
            let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
            let _ = std::process::Command::new(
                std::path::Path::new(&root)
                    .join("System32")
                    .join("shutdown.exe"),
            )
            .args(["/s", "/t", "0"])
            .creation_flags(0x0800_0000)
            .spawn();
        }
        "lock" => unsafe {
            let _ = windows::Win32::System::Shutdown::LockWorkStation();
        },
        "screen" => crate::black_screen::screen_off(),
        _ => {}
    }
}

/// Takes the shutdown privilege (held by every signed-in user, off until taken).
unsafe fn allow_shutdown() {
    use windows::Win32::Foundation::{CloseHandle, HANDLE, LUID};
    use windows::Win32::Security::{
        AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
        TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    let mut token = HANDLE::default();
    if OpenProcessToken(
        GetCurrentProcess(),
        TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
        &mut token,
    )
    .is_err()
    {
        return;
    }
    let mut luid = LUID::default();
    if LookupPrivilegeValueW(
        windows::core::PCWSTR::null(),
        windows::core::w!("SeShutdownPrivilege"),
        &mut luid,
    )
    .is_ok()
    {
        let privileges = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            Privileges: [LUID_AND_ATTRIBUTES {
                Luid: luid,
                Attributes: SE_PRIVILEGE_ENABLED,
            }],
        };
        let _ = AdjustTokenPrivileges(
            token,
            false,
            Some(&privileges as *const TOKEN_PRIVILEGES),
            0,
            None,
            None,
        );
    }
    let _ = CloseHandle(token);
}

fn label_of(label: Option<String>) -> Option<String> {
    label
        .map(|l| l.trim().chars().take(60).collect::<String>())
        .filter(|l| !l.is_empty())
}

#[tauri::command]
pub fn awake_state() -> AwakeState {
    STATE.lock().map(|s| s.clone()).unwrap_or_default()
}

/// Keeps awake, for `minutes` (none: until turned off), the screen too or not.
#[tauri::command]
pub fn awake_keep(minutes: Option<u32>, display: bool, label: Option<String>) -> AwakeState {
    let now = now_ms();
    let until = minutes
        .filter(|m| *m > 0)
        .map(|m| now + u64::from(m.min(7 * 24 * 60)) * 60_000);
    update(|s| {
        s.keep = Some(Keep {
            until,
            display,
            label: label_of(label),
            started: now,
        })
    })
}

#[tauri::command]
pub fn awake_stop() -> AwakeState {
    update(|s| s.keep = None)
}

/// Sets the sleep timer: in `minutes`, `action` ("sleep", "shutdown", "lock",
/// "screen").
#[tauri::command]
pub fn sleep_timer(
    minutes: u32,
    action: String,
    label: Option<String>,
) -> Result<AwakeState, String> {
    if !ACTIONS.contains(&action.as_str()) {
        return Err(format!("Unknown action: {action}"));
    }
    let now = now_ms();
    let minutes = minutes.clamp(1, 7 * 24 * 60);
    Ok(update(|s| {
        s.timer = Some(Timer {
            at: now + u64::from(minutes) * 60_000,
            action,
            label: label_of(label),
            started: now,
        })
    }))
}

#[tauri::command]
pub fn sleep_timer_cancel() -> AwakeState {
    update(|s| s.timer = None)
}
