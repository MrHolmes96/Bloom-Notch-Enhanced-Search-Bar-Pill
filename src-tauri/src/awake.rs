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
//! The sleep timer: after a set time the PC sleeps, shuts down, restarts,
//! locks, or turns only the screen off (Screen Off, `black_screen.rs`).
//!
//! - While a timer waits, Bloom keeps the PC from sleeping for being idle
//!   (the screen may still turn off), as an app is paused while the PC
//!   sleeps and its timer couldn't run. On a Modern Standby PC that holds
//!   it in the screen-off state instead of sleep. The lid and the power
//!   button still sleep it.
//! - Shut down and restart go through Windows' own countdown
//!   (`InitiateSystemShutdownExW`) with a 60 s warning that Windows shows,
//!   and the timer's Cancel aborts it (`shutdown /a`). It is not forced:
//!   at the end every app is asked to close and gets to save its settings
//!   first, just as with Start > Shut down. (`shutdown /s /t 60` would
//!   force it: any `/t` above 0 implies `/f`, which kills apps mid-write and
//!   can leave their settings files half-written.) An app that holds it up
//!   gets Windows' own "apps are preventing shut down" screen, as natively.
//! - Sleep: `SetSuspendState`, and on a Modern Standby PC (where Windows
//!   refuses that) the screen is turned off, which is what starts its sleep.
//! - A timer that came due while the PC slept anyway, or while Bloom wasn't
//!   running: a shut down or restart still runs (with the warning, so whoever
//!   is at the PC can cancel it), up to 12 hours late; sleep, lock and
//!   screen off are skipped, as the PC was idle already. A timer set before
//!   the PC last started is dropped.
//! - Everything is written to `awake.log` (in diagnostics).
//!
//! Both are kept in `awake.json` (Bloom's data folder), so a Bloom restart
//! keeps them.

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
/// "restart", "lock", "screen"), a preset's name if one set it, when it was
/// set.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Timer {
    pub at: u64,
    pub action: String,
    pub label: Option<String>,
    pub started: u64,
}

/// A shut down or restart Windows is counting down to (`shutdown /t`): when
/// it happens, which.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Countdown {
    pub at: u64,
    pub action: String,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug, Default)]
pub struct AwakeState {
    pub keep: Option<Keep>,
    pub timer: Option<Timer>,
    #[serde(default)]
    pub countdown: Option<Countdown>,
}

static STATE: Mutex<AwakeState> = Mutex::new(AwakeState {
    keep: None,
    timer: None,
    countdown: None,
});
static APP: OnceLock<AppHandle> = OnceLock::new();

const ACTIONS: [&str; 5] = ["sleep", "shutdown", "restart", "lock", "screen"];
/// Windows' warning before a shut down or restart, in seconds.
const WARNING_S: u64 = 60;
/// Later than this, a timer came due while the PC slept or Bloom wasn't running.
const LATE_MS: u64 = 2 * 60_000;
/// A shut down or restart this late doesn't run any more.
const TOO_LATE_MS: u64 = 12 * 60 * 60_000;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// When Windows last started (ms since 1970).
fn booted_ms() -> u64 {
    let up = unsafe { windows::Win32::System::SystemInformation::GetTickCount64() };
    now_ms().saturating_sub(up)
}

fn log(line: &str) {
    crate::perf_log::note_to("awake.log", line);
}

/// The local clock time `at` (ms since 1970) falls on, as HH:MM.
fn clock(at: u64) -> String {
    let now = now_ms();
    let local = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    let now_min = i64::from(local.wHour) * 60 + i64::from(local.wMinute);
    let delta_min = (at as i64 - now as i64).div_euclid(60_000);
    let total = now_min + delta_min;
    let days = total.div_euclid(24 * 60);
    let of_day = total.rem_euclid(24 * 60);
    let day = match days {
        0 => String::new(),
        1 => " tomorrow".into(),
        -1 => " yesterday".into(),
        d => format!(" ({d:+} days)"),
    };
    format!("{:02}:{:02}{day}", of_day / 60, of_day % 60)
}

fn action_name(action: &str) -> &str {
    match action {
        "sleep" => "sleep",
        "shutdown" => "shut down",
        "restart" => "restart",
        "lock" => "lock",
        "screen" => "screen off",
        other => other,
    }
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
    let booted = booted_ms();
    let mut kept: AwakeState = file()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if kept
        .keep
        .as_ref()
        .is_some_and(|k| k.until.is_some_and(|u| u <= now) || k.started < booted)
    {
        kept.keep = None;
    }
    if let Some(timer) = kept.timer.as_ref() {
        if timer.started < booted {
            log(&format!(
                "Sleep timer ({} at {}) dropped: Windows has started again since it was set",
                action_name(&timer.action),
                clock(timer.at)
            ));
            kept.timer = None;
        } else {
            log(&format!(
                "Sleep timer kept from before Bloom started: {} at {}",
                action_name(&timer.action),
                clock(timer.at)
            ));
        }
    }
    // Windows counts its own shut down down; shown while it lasts.
    if kept
        .countdown
        .as_ref()
        .is_some_and(|c| c.at <= now || c.at < booted)
    {
        kept.countdown = None;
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
            log("Keep awake ran out");
            update(|s| s.keep = None);
            continue;
        }
        // Windows' countdown is over: the PC is going down; if it is still
        // here well after, it was aborted from outside (shutdown /a).
        if state
            .countdown
            .as_ref()
            .is_some_and(|c| c.at + 30_000 <= now)
        {
            log("Windows' shut down countdown is over and the PC is still running (an app held it up, or it was aborted outside Bloom)");
            update(|s| s.countdown = None);
            continue;
        }
        if let Some(timer) = state.timer.clone().filter(|t| t.at <= now) {
            let late = now - timer.at;
            let name = action_name(&timer.action);
            update(|s| s.timer = None);
            let forceful = timer.action == "shutdown" || timer.action == "restart";
            if late > LATE_MS && (!forceful || late > TOO_LATE_MS) {
                log(&format!(
                    "Sleep timer ({name}) came due at {} while the PC slept or Bloom wasn't running ({} min late): skipped",
                    clock(timer.at),
                    late / 60_000
                ));
                continue;
            }
            if late > LATE_MS {
                log(&format!(
                    "Sleep timer ({name}) came due at {} while the PC slept or Bloom wasn't running ({} min late): running it now, with Windows' warning",
                    clock(timer.at),
                    late / 60_000
                ));
            } else {
                log(&format!("Sleep timer ran out: {name}"));
            }
            if timer.action == "sleep" {
                // Nothing of Bloom's should hold the PC awake now.
                unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
                held = EXECUTION_STATE(0);
                update(|s| s.keep = None);
            }
            match act(&timer.action) {
                Ok(done) => log(&format!("  {done}")),
                Err(why) => log(&format!("  failed: {why}")),
            }
            continue;
        }
        // A waiting timer keeps the PC from sleeping for being idle: an app
        // is paused while the PC sleeps, and the timer couldn't run.
        let wanted = match (&state.keep, &state.timer) {
            (Some(keep), _) if keep.display => ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED,
            (Some(_), _) | (None, Some(_)) => ES_SYSTEM_REQUIRED,
            (None, None) => EXECUTION_STATE(0),
        };
        if wanted != held {
            unsafe { SetThreadExecutionState(ES_CONTINUOUS | wanted) };
            held = wanted;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

fn shutdown_exe() -> std::process::Command {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let mut command = std::process::Command::new(
        std::path::Path::new(&root)
            .join("System32")
            .join("shutdown.exe"),
    );
    command.creation_flags(0x0800_0000);
    command
}

/// The sleep timer's action, now: what was done, or why it couldn't be.
fn act(action: &str) -> Result<String, String> {
    match action {
        "sleep" => unsafe {
            // Windows lets an app sleep the PC once it takes the shutdown
            // privilege every signed-in user has.
            allow_shutdown();
            if windows::Win32::System::Power::SetSuspendState(false, false, false) {
                return Ok("slept (SetSuspendState)".into());
            }
            let why = windows::core::Error::from_win32();
            // Modern Standby: Windows refuses SetSuspendState; its sleep
            // starts when the screen turns off.
            use windows::Win32::Foundation::{LPARAM, WPARAM};
            use windows::Win32::UI::WindowsAndMessaging::{
                PostMessageW, HWND_BROADCAST, SC_MONITORPOWER, WM_SYSCOMMAND,
            };
            PostMessageW(
                Some(HWND_BROADCAST),
                WM_SYSCOMMAND,
                WPARAM(SC_MONITORPOWER as usize),
                LPARAM(2),
            )
            .map(|_| format!("screen turned off to start Modern Standby (SetSuspendState: {why})"))
            .map_err(|e| format!("SetSuspendState: {why}; turning the screen off: {e}"))
        },
        "shutdown" | "restart" => {
            let switch = if action == "shutdown" { "shut down" } else { "restart" };
            let message = if action == "shutdown" {
                "Bloom's sleep timer: shutting down in 1 minute. Cancel it in the Awake panel (notch or dock)."
            } else {
                "Bloom's sleep timer: restarting in 1 minute. Cancel it in the Awake panel (notch or dock)."
            };
            // Not forced (see the top of this file): apps close the way
            // they do for Start > Shut down, so they save their settings.
            let message: Vec<u16> = message.encode_utf16().chain(std::iter::once(0)).collect();
            unsafe {
                use windows::Win32::System::Shutdown::{
                    InitiateSystemShutdownExW, SHTDN_REASON_FLAG_PLANNED, SHTDN_REASON_MAJOR_OTHER,
                    SHTDN_REASON_MINOR_OTHER,
                };
                allow_shutdown();
                InitiateSystemShutdownExW(
                    windows::core::PCWSTR::null(),
                    windows::core::PCWSTR(message.as_ptr()),
                    WARNING_S as u32,
                    false,
                    action == "restart",
                    SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_MINOR_OTHER | SHTDN_REASON_FLAG_PLANNED,
                )
                .map_err(|e| format!("Windows didn't start the {switch} countdown: {e}"))?;
            }
            update(|s| {
                s.countdown = Some(Countdown {
                    at: now_ms() + WARNING_S * 1000,
                    action: action.into(),
                })
            });
            Ok(format!(
                "Windows warned and is counting down {WARNING_S} s to {}",
                action_name(action)
            ))
        }
        "lock" => unsafe {
            windows::Win32::System::Shutdown::LockWorkStation()
                .map(|_| "locked".to_string())
                .map_err(|e| format!("LockWorkStation: {e}"))
        },
        "screen" => {
            crate::black_screen::screen_off();
            Ok("screen turned off".into())
        }
        other => Err(format!("unknown action {other}")),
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
    let at = now + u64::from(minutes) * 60_000;
    log(&format!(
        "Sleep timer set: {} in {minutes} min, at {}",
        action_name(&action),
        clock(at)
    ));
    Ok(update(|s| {
        s.timer = Some(Timer {
            at,
            action,
            label: label_of(label),
            started: now,
        })
    }))
}

/// Cancels the sleep timer, and a shut down or restart Windows is counting
/// down to.
#[tauri::command]
pub fn sleep_timer_cancel() -> AwakeState {
    let state = STATE.lock().map(|s| s.clone()).unwrap_or_default();
    if let Some(timer) = state.timer.as_ref() {
        log(&format!(
            "Sleep timer cancelled ({})",
            action_name(&timer.action)
        ));
    }
    if let Some(countdown) = state.countdown.as_ref() {
        let result = shutdown_exe().arg("/a").status();
        match result {
            Ok(status) if status.success() => log(&format!(
                "Windows' countdown to {} aborted",
                action_name(&countdown.action)
            )),
            Ok(status) => log(&format!(
                "shutdown /a ended with code {} (nothing to abort?)",
                status.code().unwrap_or(-1)
            )),
            Err(e) => log(&format!("shutdown /a didn't start: {e}")),
        }
    }
    update(|s| {
        s.timer = None;
        s.countdown = None;
    })
}
