//! clipboard.log (Bloom's data folder, in the diagnostics zip): which program
//! put something on the clipboard and when, so a program that takes a copy
//! back (one that restores the clipboard after reading it) shows up by name.
//!
//! Only program names and the kind of thing (a picture, text, files) are
//! written, never what was copied. Windows tells Bloom about each change
//! (AddClipboardFormatListener); Bloom never opens the clipboard, so it can't
//! get in the way of a program copying.

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::DataExchange::{
    AddClipboardFormatListener, GetClipboardOwner, IsClipboardFormatAvailable,
};
use windows::Win32::System::Ole::{CF_BITMAP, CF_DIB, CF_DIBV5, CF_HDROP, CF_UNICODETEXT};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetForegroundWindow, GetMessageW,
    GetWindowThreadProcessId, RegisterClassW, TranslateMessage, HWND_MESSAGE, MSG, WINDOW_EX_STYLE,
    WINDOW_STYLE, WNDCLASSW,
};

const WM_CLIPBOARDUPDATE: u32 = 0x031D;

/// Starts listening, on a thread of its own that sleeps until the clipboard
/// changes.
pub fn start() {
    let _ = std::thread::Builder::new()
        .name("clipboard-log".into())
        .spawn(|| unsafe { run() });
}

unsafe fn run() {
    let class = w!("BloomClipboardLog");
    let Ok(instance) = windows::Win32::System::LibraryLoader::GetModuleHandleW(None) else {
        return;
    };
    let wc = WNDCLASSW {
        lpfnWndProc: Some(window_proc),
        hInstance: instance.into(),
        lpszClassName: class,
        ..Default::default()
    };
    RegisterClassW(&wc);
    let Ok(hwnd) = CreateWindowExW(
        WINDOW_EX_STYLE(0),
        class,
        PCWSTR::null(),
        WINDOW_STYLE(0),
        0,
        0,
        0,
        0,
        Some(HWND_MESSAGE),
        None,
        Some(instance.into()),
        None,
    ) else {
        return;
    };
    if AddClipboardFormatListener(hwnd).is_err() {
        return;
    }
    let mut msg = MSG::default();
    while GetMessageW(&mut msg, None, 0, 0).as_bool() {
        let _ = TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_CLIPBOARDUPDATE {
        note_change();
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

/// The file name of the program a window belongs to.
unsafe fn program_of(hwnd: HWND) -> String {
    if hwnd.is_invalid() {
        return "nobody".into();
    }
    let mut pid = 0u32;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == std::process::id() {
        return "Bloom".into();
    }
    crate::commands::process_image_path(pid)
        .and_then(|path| path.rsplit('\\').next().map(str::to_string))
        .unwrap_or_else(|| format!("process {pid}"))
}

unsafe fn note_change() {
    let has = |format: u16| IsClipboardFormatAvailable(format as u32).is_ok();
    let mut kinds = Vec::new();
    if has(CF_DIB.0) || has(CF_DIBV5.0) || has(CF_BITMAP.0) {
        kinds.push("a picture");
    }
    if has(CF_UNICODETEXT.0) {
        kinds.push("text");
    }
    if has(CF_HDROP.0) {
        kinds.push("files");
    }
    let what = if kinds.is_empty() {
        "something else (or emptied it)".to_string()
    } else {
        kinds.join(" and ")
    };
    let owner = program_of(GetClipboardOwner().unwrap_or_default());
    let front = program_of(GetForegroundWindow());
    log(&format!(
        "{owner} put {what} on the clipboard ({front} in front)"
    ));
}

fn log(line: &str) {
    use std::io::Write;
    let Some(path) = crate::utils::data_file("clipboard.log") else {
        return;
    };
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > 48 * 1024) {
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
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03} {line}",
            time.wYear,
            time.wMonth,
            time.wDay,
            time.wHour,
            time.wMinute,
            time.wSecond,
            time.wMilliseconds
        );
    }
}
