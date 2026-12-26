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
//!   and the timer's Cancel aborts it (`shutdown /a`). It is forced: at the
//!   end Windows still asks every app to close, so they save their settings,
//!   but one that refuses or hangs is ended once its time is up. Without
//!   that a single app could hold the PC on all night, and Windows takes no
//!   other shut down while it waits for it.
//! - Bloom then looks whether it happened. If the PC is still on well after
//!   the countdown, or Windows didn't start one, it tries again (a few
//!   times), unless somebody has used the PC since: then it was called off.
//! - Sleep: `SetSuspendState`, whose yes doesn't mean the PC sleeps, least
//!   of all on a Modern Standby PC. So Bloom lets go of everything of its
//!   own that keeps the PC awake (Screen Off's request too), asks, and looks
//!   whether the PC really slept: its own clock stands still meanwhile. If
//!   not, it turns the screen off (what starts Modern Standby) and asks
//!   again, until the PC sleeps, somebody uses it, or it has tried enough.
//! - A timer that came due while the PC slept anyway, or while Bloom wasn't
//!   running: sleep, lock and screen off are skipped, as the PC was idle
//!   already. A shut down or restart waits a moment for somebody to show up,
//!   and only runs if nobody does (up to 12 hours late): opening the laptop
//!   in the morning doesn't shut it down. A timer set before the PC last
//!   started is dropped.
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
/// How long a late shut down or restart waits for somebody to show up.
const LATE_WAIT_MS: u64 = 90_000;
/// How long after Windows' countdown the PC should be off.
const GRACE_MS: u64 = 60_000;
/// How often a shut down or restart is tried in all.
const SHUTDOWN_TRIES: u32 = 4;
/// How often the PC is asked to sleep in all.
const SLEEP_TRIES: u32 = 5;
/// Bloom's clock standing still for this long: the PC slept.
const SLEPT_MS: u64 = 15_000;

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

/// When the keyboard, the mouse or the touchscreen was last used (ms since
/// 1970).
fn last_input_ms() -> u64 {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    unsafe {
        if !GetLastInputInfo(&mut info).as_bool() {
            return 0;
        }
        now_ms().saturating_sub(u64::from(GetTickCount().wrapping_sub(info.dwTime)))
    }
}

/// Whether somebody has used the PC since `since` (ms since 1970). A second
/// is let go: the click that set something off isn't somebody coming back.
fn used_since(since: u64) -> bool {
    last_input_ms() > since + 1000
}

/// Whether the PC is locked (none: Windows doesn't say).
fn locked() -> Option<bool> {
    use windows::Win32::System::RemoteDesktop::{
        WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW,
        WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK, WTS_SESSIONSTATE_UNLOCK,
    };
    let mut data = windows::core::PWSTR::null();
    let mut size = 0u32;
    unsafe {
        WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut data,
            &mut size,
        )
        .ok()?;
        let mut state = None;
        if !data.is_null() && size as usize >= std::mem::size_of::<WTSINFOEXW>() {
            let info = std::ptr::read_unaligned(data.0 as *const WTSINFOEXW);
            if info.Level == 1 {
                state = match info.Data.WTSInfoExLevel1.SessionFlags as u32 {
                    WTS_SESSIONSTATE_LOCK => Some(true),
                    WTS_SESSIONSTATE_UNLOCK => Some(false),
                    _ => None,
                };
            }
        }
        WTSFreeMemory(data.0 as *mut _);
        state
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

/// A shut down or restart Bloom sees through: when to look at it next, how
/// often it was tried, and since when somebody using the PC calls it off.
#[derive(Clone, PartialEq, Debug)]
struct Pending {
    action: String,
    tries: u32,
    since: u64,
    look_at: u64,
}

static PENDING: Mutex<Option<Pending>> = Mutex::new(None);

fn set_pending(pending: Option<Pending>) {
    if let Ok(mut slot) = PENDING.lock() {
        *slot = pending;
    }
}

/// What to do about a shut down or restart that is being seen through.
#[derive(PartialEq, Debug)]
enum Next {
    /// Not time to look yet.
    Wait,
    /// Windows is on its way down.
    GoingDown,
    /// Somebody uses the PC: left alone.
    CalledOff,
    Try,
    GiveUp,
}

fn next_step(pending: &Pending, now: u64, going_down: bool, used: bool) -> Next {
    if now < pending.look_at {
        Next::Wait
    } else if going_down {
        Next::GoingDown
    } else if used {
        Next::CalledOff
    } else if pending.tries >= SHUTDOWN_TRIES {
        Next::GiveUp
    } else {
        Next::Try
    }
}

/// What becomes of a timer that is `late` ms past its time.
#[derive(PartialEq, Debug)]
enum Due {
    Run,
    /// Once it is clear that nobody is at the PC.
    IfNobodyIsThere,
    Skip,
}

fn due(action: &str, late: u64) -> Due {
    let ends_windows = action == "shutdown" || action == "restart";
    if late <= LATE_MS {
        Due::Run
    } else if ends_windows && late <= TOO_LATE_MS {
        Due::IfNobodyIsThere
    } else {
        Due::Skip
    }
}

/// Starts a shut down or restart and has it looked after.
fn end_windows(action: &str, tries: u32, since: u64) {
    let now = now_ms();
    let started = start_countdown(action);
    match &started {
        Ok(done) => log(&format!("  {done}")),
        Err(why) => log(&format!("  failed: {why}")),
    }
    set_pending(Some(Pending {
        action: action.into(),
        tries,
        since,
        look_at: match started {
            Ok(_) => now + WARNING_S * 1000 + GRACE_MS,
            Err(_) => now + 15_000,
        },
    }));
}

/// Looks after a shut down or restart that was started.
fn see_through() {
    let Some(pending) = PENDING.lock().ok().and_then(|p| p.clone()) else {
        return;
    };
    let now = now_ms();
    let name = action_name(&pending.action);
    match next_step(
        &pending,
        now,
        crate::utils::session_ending(),
        used_since(pending.since),
    ) {
        Next::Wait => {}
        Next::GoingDown => set_pending(Some(Pending {
            look_at: now + GRACE_MS,
            ..pending
        })),
        Next::CalledOff => {
            log(&format!(
                "The PC is still on and somebody is using it: the timer's {name} is left at that"
            ));
            set_pending(None);
        }
        Next::GiveUp => {
            log(&format!(
                "The PC is still on after {} tries to {name}: given up",
                pending.tries
            ));
            set_pending(None);
        }
        Next::Try => {
            let tries = pending.tries + 1;
            log(&format!(
                "Nobody is at the PC and it is still on: {name}, try {tries} of {SHUTDOWN_TRIES}"
            ));
            end_windows(&pending.action, tries, pending.since);
        }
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
    let before = kept.clone();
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
    if let Some(countdown) = kept.countdown.as_ref() {
        set_pending(Some(Pending {
            action: countdown.action.clone(),
            tries: 1,
            since: now,
            look_at: countdown.at + GRACE_MS,
        }));
    }
    if let Ok(mut state) = STATE.lock() {
        *state = kept.clone();
    }
    if kept != before {
        changed(&kept);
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
        // Windows' countdown is over; `see_through` looks after what follows.
        if state
            .countdown
            .as_ref()
            .is_some_and(|c| c.at + 30_000 <= now)
        {
            update(|s| s.countdown = None);
            continue;
        }
        if let Some(timer) = state.timer.clone().filter(|t| t.at <= now) {
            let late = now - timer.at;
            let name = action_name(&timer.action);
            // Only this timer: one set or cancelled this very moment stays so.
            let mut taken = false;
            update(|s| {
                if s.timer.as_ref() == Some(&timer) {
                    s.timer = None;
                    taken = true;
                }
            });
            if !taken {
                continue;
            }
            let was_late = format!(
                "Sleep timer ({name}) came due at {} while the PC slept or Bloom wasn't running ({} min late)",
                clock(timer.at),
                late / 60_000
            );
            match due(&timer.action, late) {
                Due::Skip => log(&format!("{was_late}: skipped")),
                Due::IfNobodyIsThere => {
                    log(&format!("{was_late}: it runs if nobody shows up at the PC"));
                    set_pending(Some(Pending {
                        action: timer.action.clone(),
                        tries: 0,
                        since: now,
                        look_at: now + LATE_WAIT_MS,
                    }));
                }
                Due::Run => {
                    log(&format!("Sleep timer ran out: {name}"));
                    match timer.action.as_str() {
                        "shutdown" | "restart" => end_windows(&timer.action, 1, now),
                        "sleep" => {
                            // Nothing of Bloom's should hold the PC awake now.
                            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
                            held = EXECUTION_STATE(0);
                            update(|s| s.keep = None);
                            sleep_soundly();
                        }
                        action => match act(action) {
                            Ok(done) => log(&format!("  {done}")),
                            Err(why) => log(&format!("  failed: {why}")),
                        },
                    }
                }
            }
            continue;
        }
        see_through();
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

/// Windows' own countdown to a shut down or restart, with its warning.
fn start_countdown(action: &str) -> Result<String, String> {
    let message = if action == "shutdown" {
        "Bloom's sleep timer: shutting down in 1 minute. Cancel it in the Awake panel (notch or dock)."
    } else {
        "Bloom's sleep timer: restarting in 1 minute. Cancel it in the Awake panel (notch or dock)."
    };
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
            // Forced (see the top of this file): apps are asked to close, and
            // one that won't can't keep the PC on.
            true,
            action == "restart",
            SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_MINOR_OTHER | SHTDN_REASON_FLAG_PLANNED,
        )
        .map_err(|e| {
            format!(
                "Windows didn't start its countdown to {}: {e}",
                action_name(action)
            )
        })?;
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

/// How a wait for the PC to fall asleep ended.
#[derive(PartialEq, Debug)]
enum Waited {
    /// It slept, from when until when.
    Slept(u64, u64),
    /// Somebody uses it.
    Used,
    /// The timer was set again, or keeping awake was turned on.
    Changed,
    Awake,
}

/// Whether Bloom's clock stood still between two looks at it: the PC slept.
fn stood_still(before: u64, now: u64) -> bool {
    now.saturating_sub(before) >= SLEPT_MS
}

/// Waits up to `wait` ms for the PC to fall asleep (and wake again).
fn wait_for_sleep(asked: u64, wait: u64) -> Waited {
    let started = now_ms();
    let mut before = started;
    let was_locked = locked() == Some(true);
    loop {
        std::thread::sleep(Duration::from_millis(500));
        let now = now_ms();
        if stood_still(before, now) {
            return Waited::Slept(before, now);
        }
        before = now;
        // Signing in by face or finger is somebody too.
        if used_since(asked) || (was_locked && locked() == Some(false)) {
            return Waited::Used;
        }
        if STATE
            .lock()
            .is_ok_and(|s| s.keep.is_some() || s.timer.is_some())
        {
            return Waited::Changed;
        }
        if now >= started + wait {
            return Waited::Awake;
        }
    }
}

/// How this PC sleeps, for the log.
fn sleep_kind() -> &'static str {
    use windows::Win32::System::Power::{GetPwrCapabilities, SYSTEM_POWER_CAPABILITIES};
    let mut can = SYSTEM_POWER_CAPABILITIES::default();
    if !unsafe { GetPwrCapabilities(&mut can) } {
        return "Windows doesn't say how this PC sleeps";
    }
    match (can.SystemS1 || can.SystemS2 || can.SystemS3, can.AoAc) {
        (true, _) => "this PC sleeps the classic way (S3)",
        (false, true) => "this PC sleeps with Modern Standby",
        (false, false) => "this PC has no sleep state",
    }
}

/// Whether an app or a driver asks Windows to stay awake right now.
fn kept_awake() -> bool {
    use windows::Win32::System::Power::{
        CallNtPowerInformation, SystemExecutionState, ES_SYSTEM_REQUIRED,
    };
    let mut state = 0u32;
    let status = unsafe {
        CallNtPowerInformation(
            SystemExecutionState,
            None,
            0,
            Some(&mut state as *mut u32 as *mut _),
            std::mem::size_of::<u32>() as u32,
        )
    };
    status.is_ok() && state & ES_SYSTEM_REQUIRED.0 != 0
}

/// Puts the PC to sleep and makes sure it does (see the top of this file), on
/// a thread of its own: keeping awake and new timers go on working.
fn sleep_soundly() {
    static BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    use std::sync::atomic::Ordering;
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let started = std::thread::Builder::new()
        .name("bloom-sleep".into())
        .spawn(|| {
            log(&format!("  {}", sleep_kind()));
            crate::black_screen::let_go();
            for attempt in 1..=SLEEP_TRIES {
                if sleep_once(attempt) {
                    break;
                }
                if attempt == SLEEP_TRIES {
                    log("  the PC didn't stay asleep: given up");
                }
            }
            BUSY.store(false, Ordering::SeqCst);
        });
    if started.is_err() {
        BUSY.store(false, Ordering::SeqCst);
    }
}

/// Asks once: true when that is it (the PC slept until somebody came back,
/// or somebody is using it).
fn sleep_once(attempt: u32) -> bool {
    let asked = now_ms();
    // Windows lets an app sleep the PC once it takes the shutdown privilege
    // every signed-in user has.
    let yes = unsafe {
        allow_shutdown();
        windows::Win32::System::Power::SetSuspendState(false, false, false)
    };
    let why = windows::core::Error::from_win32();
    let answered = now_ms();
    // On a PC with classic sleep the answer comes after waking up.
    let mut waited = if stood_still(asked, answered) {
        Waited::Slept(asked, answered)
    } else {
        log(&if yes {
            format!("  try {attempt}: Windows said yes to sleep")
        } else {
            format!("  try {attempt}: Windows refused to sleep ({why})")
        });
        wait_for_sleep(asked, if yes { 30_000 } else { 0 })
    };
    if waited == Waited::Awake {
        log(&format!(
            "  still awake{}: turning the screen off, which starts Modern Standby",
            if kept_awake() {
                " (an app or a driver asks Windows to stay awake)"
            } else {
                ""
            }
        ));
        display_off();
        waited = wait_for_sleep(asked, 90_000);
    }
    match waited {
        Waited::Slept(from, to) => slept(from, to),
        Waited::Used => {
            log("  somebody is using the PC: left awake");
            true
        }
        Waited::Changed => {
            log("  a timer or keep awake was set meanwhile: left awake");
            true
        }
        Waited::Awake => {
            log("  still awake");
            false
        }
    }
}

/// The PC slept: from here on somebody waking it has all the time there is.
/// True when that is it, false when it woke by itself and stayed on, with
/// nobody there, so it is asked to sleep again.
fn slept(from: u64, mut to: u64) -> bool {
    let mut wakes = 0u32;
    let ended = loop {
        // The key or the lid that woke it came a moment before Bloom went on.
        match wait_for_sleep(to.saturating_sub(5000), 120_000) {
            Waited::Slept(_, again) => {
                wakes += 1;
                to = again;
            }
            other => break other,
        }
    };
    log(&format!(
        "  the PC slept from {} to {} ({} min{})",
        clock(from),
        clock(to),
        (to - from) / 60_000,
        if wakes > 0 {
            format!(", {wakes} short wake-ups between")
        } else {
            String::new()
        }
    ));
    if ended != Waited::Awake {
        return true;
    }
    // Only a locked PC is surely nobody's: an open one is left as it is.
    if locked() != Some(true) {
        log("  awake again and not locked: left awake");
        return true;
    }
    log("  awake again by itself, with nobody at the PC");
    false
}

fn display_off() {
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        PostMessageW, HWND_BROADCAST, SC_MONITORPOWER, WM_SYSCOMMAND,
    };
    unsafe {
        let _ = PostMessageW(
            Some(HWND_BROADCAST),
            WM_SYSCOMMAND,
            WPARAM(SC_MONITORPOWER as usize),
            LPARAM(2),
        );
    }
}

/// The timer's action for lock and screen off, now: what was done, or why it
/// couldn't be.
fn act(action: &str) -> Result<String, String> {
    match action {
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
    set_pending(None);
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
    set_pending(None);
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

#[cfg(test)]
mod tests {
    use super::*;

    fn pending(tries: u32) -> Pending {
        Pending {
            action: "shutdown".into(),
            tries,
            since: 0,
            look_at: 1000,
        }
    }

    #[test]
    fn a_shut_down_is_seen_through() {
        // Not looked at before its time, whatever else is so.
        assert_eq!(next_step(&pending(1), 999, false, true), Next::Wait);
        // On its way down: left to it.
        assert_eq!(next_step(&pending(1), 1000, true, false), Next::GoingDown);
        // Still on, nobody there: tried again, up to the last try.
        assert_eq!(next_step(&pending(1), 1000, false, false), Next::Try);
        assert_eq!(next_step(&pending(3), 1000, false, false), Next::Try);
        assert_eq!(next_step(&pending(4), 1000, false, false), Next::GiveUp);
        // Somebody uses the PC: never shut down under them.
        assert_eq!(next_step(&pending(1), 1000, false, true), Next::CalledOff);
        assert_eq!(next_step(&pending(0), 1000, false, true), Next::CalledOff);
    }

    #[test]
    fn late_timers() {
        let hour = 60 * 60_000;
        for action in ACTIONS {
            assert_eq!(due(action, 0), Due::Run);
            assert_eq!(due(action, LATE_MS), Due::Run);
            assert_eq!(due(action, 13 * hour), Due::Skip);
        }
        assert_eq!(due("shutdown", hour), Due::IfNobodyIsThere);
        assert_eq!(due("restart", hour), Due::IfNobodyIsThere);
        assert_eq!(due("sleep", hour), Due::Skip);
        assert_eq!(due("lock", hour), Due::Skip);
        assert_eq!(due("screen", hour), Due::Skip);
    }

    #[test]
    fn asleep_is_when_the_clock_stood_still() {
        assert!(!stood_still(10_000, 10_500));
        assert!(!stood_still(10_000, 13_000));
        assert!(stood_still(10_000, 10_000 + SLEPT_MS));
        assert!(stood_still(10_000, 10_000 + 3 * 60 * 60_000));
        // The clock set back meanwhile isn't sleep.
        assert!(!stood_still(10_000, 5_000));
    }
}
