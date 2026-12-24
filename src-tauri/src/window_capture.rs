//! Pictures of windows for the dock's static previews.
//!
//! A window's picture is taken at the moments its look matters, never on a
//! timer and never while it is being used: a moment after it opens, when it
//! stops being the window in front (it is still on screen then, so its
//! preview is how it was left), when its title changes while it is in front
//! (a browser's tab), when the dock is pointed at, when its preview card
//! opens (so the card shows it as it is now), and right before the dock
//! minimizes it. Each is skipped when the window's picture is only seconds
//! old, and full-screen windows (games, video) are never taken in the
//! background.
//!
//! It is taken with PrintWindow, which costs nothing while it isn't used.
//! Only for a window that gives no real picture that way (some apps drawn by
//! the graphics card), and only when its preview is wanted,
//! Windows.Graphics.Capture is tried, the way Windows' capture tools take
//! windows. That needs a graphics device, which is made on the power-saving
//! graphics chip and let go right after the picture: while Bloom held one on
//! a laptop's second (NVIDIA) chip, Bloom counted as an app using that chip,
//! and G-Helper's "Stop all apps using GPU when switching to Eco" ended it.
//!
//! A picture that is see-through or all black (an app that hasn't drawn yet)
//! is never kept as a window's snapshot.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use windows::core::Interface;
use windows::Graphics::Capture::{
    Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::{HMODULE, HWND, RECT};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_UNKNOWN};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_SDK_VERSION,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter, IDXGIDevice, IDXGIFactory6, DXGI_GPU_PREFERENCE_MINIMUM_POWER,
};
use windows::Win32::System::WinRT::Direct3D11::{
    CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;

/// The square a preview's picture is fitted into, in pixels: like Windows'
/// taskbar thumbnails, a window's longer side fills it, so a window snapped
/// to half the screen gets as big a preview as a full one, in its own shape.
/// Big enough to stay sharp on the dock's 200-point cards at up to 180 %.
pub const PREVIEW_BOX: u32 = 360;

/// One picture of a window, ready for a preview card.
pub struct Snapshot {
    /// A PNG data URI.
    pub image: String,
    /// It shows something (not see-through, not all black), so it may be
    /// kept as the window's snapshot.
    pub usable: bool,
}

/// Width, height and RGBA pixels.
type Pixels = (u32, u32, Vec<u8>);

/// The window's picture, scaled down to fit `max_width` x `max_height`.
/// `thorough` also tries Windows.Graphics.Capture when PrintWindow gives no
/// real picture (only when a preview is wanted, never in the background).
pub fn snapshot(hwnd: HWND, max_width: u32, max_height: u32, thorough: bool) -> Option<Snapshot> {
    let printed = print_window(hwnd);
    let pixels = match printed {
        Some(pixels) if looks_real(&pixels.2) => pixels,
        printed => match thorough.then(|| capture(hwnd)).flatten() {
            Some(captured) if looks_real(&captured.2) => captured,
            _ => printed?,
        },
    };
    let usable = looks_real(&pixels.2);
    let image = encode(pixels.0, pixels.1, pixels.2, max_width, max_height)?;
    Some(Snapshot { image, usable })
}

// ---------------------------------------------------------------- each window's snapshot

/// The picture kept for a window (for when it is minimized), and when.
pub fn cached(hwnd: HWND) -> Option<(String, i64)> {
    crate::state::THUMBNAIL_CACHE
        .get()?
        .lock()
        .ok()?
        .get(&(hwnd.0 as isize))
        .cloned()
}

/// How long ago the window's picture was taken (`i64::MAX` without one).
pub fn age_ms(hwnd: HWND) -> i64 {
    cached(hwnd).map_or(i64::MAX, |(_, at)| crate::utils::get_now_ms() - at)
}

fn keep(hwnd: HWND, image: String) {
    let Some(cache) = crate::state::THUMBNAIL_CACHE.get() else {
        return;
    };
    if let Ok(mut cache) = cache.lock() {
        cache.insert(hwnd.0 as isize, (image, crate::utils::get_now_ms()));
        // Windows that are gone; minimized ones are still windows and stay.
        if cache.len() > 15 {
            use windows::Win32::UI::WindowsAndMessaging::IsWindow;
            cache.retain(|&k, _| unsafe { IsWindow(Some(HWND(k as *mut _))).as_bool() });
        }
    }
}

/// Takes the window's picture for a preview card and keeps it as its
/// snapshot when it shows something.
pub fn take(hwnd: HWND, max_width: u32, max_height: u32, thorough: bool) -> Option<Snapshot> {
    // A minimized window can't be taken: its snapshot stays as it was.
    if unsafe { windows::Win32::UI::WindowsAndMessaging::IsIconic(hwnd) }.as_bool() {
        return None;
    }
    let shot = snapshot(hwnd, max_width, max_height, thorough)?;
    if shot.usable {
        keep(hwnd, shot.image.clone());
    }
    Some(shot)
}

// ---------------------------------------------------------------- Windows.Graphics.Capture

/// One capture at a time.
static CAPTURING: Mutex<()> = Mutex::new(());

/// Made for one picture and let go after it (see the top of this file).
struct Devices {
    d3d: ID3D11Device,
    context: ID3D11DeviceContext,
    winrt: IDirect3DDevice,
}

/// The graphics chip Windows counts as power saving: a laptop's built-in
/// one, or the only one there is.
fn power_saving_chip() -> Option<IDXGIAdapter> {
    unsafe {
        let factory: IDXGIFactory6 = CreateDXGIFactory1().ok()?;
        factory
            .EnumAdapterByGpuPreference(0, DXGI_GPU_PREFERENCE_MINIMUM_POWER)
            .ok()
    }
}

fn create_devices() -> Option<Devices> {
    let chip = power_saving_chip();
    unsafe {
        let mut device: Option<ID3D11Device> = None;
        let mut context: Option<ID3D11DeviceContext> = None;
        D3D11CreateDevice(
            chip.as_ref(),
            // Windows takes a chip that is named only with "unknown" here.
            if chip.is_some() {
                D3D_DRIVER_TYPE_UNKNOWN
            } else {
                D3D_DRIVER_TYPE_HARDWARE
            },
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )
        .ok()?;
        let (d3d, context) = (device?, context?);
        let dxgi: IDXGIDevice = d3d.cast().ok()?;
        let winrt: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&dxgi)
            .ok()?
            .cast()
            .ok()?;
        Some(Devices {
            d3d,
            context,
            winrt,
        })
    }
}

/// Closes the capture when it goes, however the capture ends.
struct Capture {
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
}

impl Drop for Capture {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

/// Windows lets Bloom take windows without the yellow frame it otherwise
/// draws around a window being captured (Windows 11; asked once). Without
/// that, windows are taken with PrintWindow instead, so no frame ever shows.
fn borderless_allowed() -> bool {
    static ALLOWED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ALLOWED.get_or_init(|| {
        use windows::Graphics::Capture::{GraphicsCaptureAccess, GraphicsCaptureAccessKind};
        use windows::Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus;
        GraphicsCaptureSession::IsSupported().unwrap_or(false)
            && GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless)
                .and_then(|request| request.get())
                .is_ok_and(|status| status == AppCapabilityAccessStatus::Allowed)
    })
}

fn capture(hwnd: HWND) -> Option<Pixels> {
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if !borderless_allowed() {
        return None;
    }
    let _one = CAPTURING.lock().ok()?;
    let devices = create_devices()?;
    capture_with(&devices, hwnd)
}

/// The window's picture, or none (it can't be captured, no picture came, or
/// the graphics device failed).
fn capture_with(devices: &Devices, hwnd: HWND) -> Option<Pixels> {
    let interop =
        windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>().ok()?;
    let item: GraphicsCaptureItem = unsafe { interop.CreateForWindow(hwnd) }.ok()?;
    let size = item.Size().ok()?;
    if size.Width < 16 || size.Height < 16 || size.Width > 7680 || size.Height > 4320 {
        return None;
    }
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
        &devices.winrt,
        DirectXPixelFormat::B8G8R8A8UIntNormalized,
        1,
        size,
    )
    .ok()?;
    let session = pool.CreateCaptureSession(&item).ok()?;
    let capture = Capture { pool, session };
    let _ = capture.session.SetIsCursorCaptureEnabled(false);
    // Without this (older Windows) Windows draws a yellow frame around the
    // window while it is taken: PrintWindow is used instead.
    capture.session.SetIsBorderRequired(false).ok()?;
    capture.session.StartCapture().ok()?;

    let started = Instant::now();
    let frame = loop {
        if let Ok(frame) = capture.pool.TryGetNextFrame() {
            break frame;
        }
        if started.elapsed() > Duration::from_millis(250) {
            return None;
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    let pixels = read_frame(devices, &frame);
    let _ = frame.Close();
    pixels
}

fn read_frame(
    devices: &Devices,
    frame: &windows::Graphics::Capture::Direct3D11CaptureFrame,
) -> Option<Pixels> {
    unsafe {
        let surface = frame.Surface().ok()?;
        let access: IDirect3DDxgiInterfaceAccess = surface.cast().ok()?;
        let texture: ID3D11Texture2D = access.GetInterface().ok()?;
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        texture.GetDesc(&mut desc);
        let content = frame.ContentSize().ok()?;
        let width = (content.Width.max(0) as u32).min(desc.Width);
        let height = (content.Height.max(0) as u32).min(desc.Height);
        if width < 16 || height < 16 {
            return None;
        }
        desc.Usage = D3D11_USAGE_STAGING;
        desc.BindFlags = 0;
        desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        desc.MiscFlags = 0;
        let mut staging: Option<ID3D11Texture2D> = None;
        devices
            .d3d
            .CreateTexture2D(&desc, None, Some(&mut staging))
            .ok()?;
        let staging = staging?;
        devices.context.CopyResource(&staging, &texture);
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        devices
            .context
            .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
            .ok()?;
        let mut pixels = vec![0u8; (width * height * 4) as usize];
        let row = (width * 4) as usize;
        for y in 0..height as usize {
            let source = std::slice::from_raw_parts(
                (mapped.pData as *const u8).add(y * mapped.RowPitch as usize),
                row,
            );
            let target = &mut pixels[y * row..(y + 1) * row];
            for (to, from) in target.chunks_exact_mut(4).zip(source.chunks_exact(4)) {
                // BGRA (alpha premultiplied) to straight RGBA.
                let alpha = from[3];
                let unpremultiply = |c: u8| {
                    if alpha == 0 || alpha == 255 {
                        c
                    } else {
                        ((c as u32 * 255 + alpha as u32 / 2) / alpha as u32).min(255) as u8
                    }
                };
                to[0] = unpremultiply(from[2]);
                to[1] = unpremultiply(from[1]);
                to[2] = unpremultiply(from[0]);
                to[3] = alpha;
            }
        }
        devices.context.Unmap(&staging, 0);
        Some((width, height, pixels))
    }
}

// ---------------------------------------------------------------- PrintWindow

fn print_window(hwnd: HWND) -> Option<Pixels> {
    unsafe {
        use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
        use windows::Win32::Graphics::Gdi::{
            CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
            PatBlt, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLACKNESS,
            DIB_RGB_COLORS, HDC,
        };
        use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsWindow};
        #[link(name = "user32")]
        extern "system" {
            fn PrintWindow(hwnd: HWND, hdc: HDC, flags: u32) -> i32;
        }
        /// Includes content drawn by the graphics card.
        const PW_RENDERFULLCONTENT: u32 = 2;

        if !IsWindow(Some(hwnd)).as_bool() {
            return None;
        }
        // PrintWindow draws the whole window, invisible resize borders
        // included; the picture is the part Windows shows (its frame), as in
        // Windows' own thumbnails, so it has no dark strips at the sides and
        // nothing cut off.
        let mut window = RECT::default();
        if GetWindowRect(hwnd, &mut window).is_err() {
            return None;
        }
        let mut frame = window;
        let _ = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut frame as *mut _ as *mut _,
            std::mem::size_of::<RECT>() as u32,
        );
        if window.right - window.left <= 100
            || window.bottom - window.top <= 100
            || window.right - window.left > 7680
            || window.bottom - window.top > 4320
        {
            return None;
        }
        let full_width = window.right - window.left;
        let full_height = window.bottom - window.top;
        let screen = GetDC(None);
        let memory = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, full_width, full_height);
        let old = SelectObject(memory, bitmap.into());
        // Black, so what the window doesn't draw is known.
        let _ = PatBlt(memory, 0, 0, full_width, full_height, BLACKNESS);
        let mut result = None;
        if PrintWindow(hwnd, memory, PW_RENDERFULLCONTENT) != 0 {
            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: full_width,
                    biHeight: -full_height,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut whole = vec![0u8; (full_width * full_height * 4) as usize];
            if GetDIBits(
                memory,
                bitmap,
                0,
                full_height as u32,
                Some(whole.as_mut_ptr() as *mut _),
                &mut info,
                DIB_RGB_COLORS,
            ) != 0
            {
                // An app Windows scales up for the display (one not made for
                // its scale: Java apps like RuneLite, older programs) draws
                // itself at its own, smaller size, into the corner of the
                // picture: then the picture is that drawing, so it fills the
                // preview like every other window's.
                let scale = draw_scale(hwnd);
                let (_, _, left, top, width, height) =
                    if scale > 1.0 && drawn_smaller(&whole, full_width, full_height, scale) {
                        drawn_part(window, frame, scale)
                    } else {
                        drawn_part(window, frame, 1.0)
                    };
                if width > 50 && height > 50 {
                    let row = (full_width * 4) as usize;
                    let mut pixels = Vec::with_capacity((width * height * 4) as usize);
                    for y in top..top + height {
                        let start = y as usize * row + left as usize * 4;
                        pixels.extend_from_slice(&whole[start..start + width as usize * 4]);
                    }
                    for pixel in pixels.chunks_exact_mut(4) {
                        pixel.swap(0, 2);
                        // GDI leaves alpha undefined.
                        pixel[3] = 255;
                    }
                    result = Some((width as u32, height as u32, pixels));
                }
            }
        }
        SelectObject(memory, old);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(memory);
        ReleaseDC(None, screen);
        result
    }
}

/// How many screen pixels each pixel the window draws takes: above 1 for an
/// app Windows scales up because it isn't made for the display's scale
/// (it draws at 96 DPI, or at the scale Windows started with, and shows on
/// a display set to more).
pub fn draw_scale(hwnd: HWND) -> f64 {
    use windows::Win32::Graphics::Gdi::{MonitorFromWindow, MONITOR_DEFAULTTONEAREST};
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, GetDpiForWindow, MDT_EFFECTIVE_DPI};
    unsafe {
        let drawn = GetDpiForWindow(hwnd);
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let (mut shown, mut _y) = (0u32, 0u32);
        if drawn == 0 || GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut shown, &mut _y).is_err()
        {
            return 1.0;
        }
        scale_between(drawn, shown)
    }
}

/// Screen pixels per drawn pixel for a window drawn at `drawn` DPI on a
/// display at `shown` DPI (1 when the app draws at the display's scale).
pub fn scale_between(drawn: u32, shown: u32) -> f64 {
    if drawn == 0 || shown == 0 {
        return 1.0;
    }
    let scale = shown as f64 / drawn as f64;
    if scale > 1.01 {
        scale
    } else {
        1.0
    }
}

/// Whether a window's picture (`width` x `height`, BGRA, black where it
/// drew nothing) was drawn at `scale` times smaller than it shows: nothing
/// past that smaller size, to the right and below.
pub fn drawn_smaller(bgra: &[u8], width: i32, height: i32, scale: f64) -> bool {
    let drawn_width = (width as f64 / scale).ceil() as i32 + 2;
    let drawn_height = (height as f64 / scale).ceil() as i32 + 2;
    if drawn_width >= width || drawn_height >= height {
        return false;
    }
    let empty = |x: i32, y: i32| {
        let at = ((y * width + x) * 4) as usize;
        bgra.get(at..at + 3).is_some_and(|p| p == [0, 0, 0])
    };
    // Every fourth pixel of the strip on the right and the strip below.
    let right = (0..height)
        .step_by(4)
        .all(|y| (drawn_width..width).step_by(4).all(|x| empty(x, y)));
    right
        && (drawn_height..height)
            .step_by(4)
            .all(|y| (0..drawn_width).step_by(4).all(|x| empty(x, y)))
}

/// What PrintWindow draws for a window and the part of it Windows shows, at
/// the size the app draws itself (`scale` screen pixels to each of its
/// pixels): the whole drawing's width and height, then the visible part's
/// left, top, width and height.
pub fn drawn_part(window: RECT, frame: RECT, scale: f64) -> (i32, i32, i32, i32, i32, i32) {
    let down = |value: i32| (value as f64 / scale).round() as i32;
    let full_width = down(window.right - window.left).max(1);
    let full_height = down(window.bottom - window.top).max(1);
    let (left, top, width, height) = visible_part(window, frame);
    let left = down(left).clamp(0, full_width - 1);
    let top = down(top).clamp(0, full_height - 1);
    let width = down(width).clamp(1, full_width - left);
    let height = down(height).clamp(1, full_height - top);
    (full_width, full_height, left, top, width, height)
}

/// The part of a window Windows shows (its frame) inside its whole rectangle:
/// left and top offset, width and height, kept inside the rectangle.
pub fn visible_part(window: RECT, frame: RECT) -> (i32, i32, i32, i32) {
    let full_width = window.right - window.left;
    let full_height = window.bottom - window.top;
    let left = (frame.left - window.left).clamp(0, full_width);
    let top = (frame.top - window.top).clamp(0, full_height);
    let right = (frame.right - window.left).clamp(left, full_width);
    let bottom = (frame.bottom - window.top).clamp(top, full_height);
    if right - left <= 0 || bottom - top <= 0 {
        return (0, 0, full_width, full_height);
    }
    (left, top, right - left, bottom - top)
}

// ---------------------------------------------------------------- the picture

/// Whether a picture shows something: not (almost) entirely see-through, and
/// not all black.
pub fn looks_real(rgba: &[u8]) -> bool {
    let count = rgba.len() / 4;
    if count == 0 {
        return false;
    }
    let step = (count / 4096).max(1);
    let (mut seen, mut visible, mut brightest) = (0usize, 0usize, 0u32);
    for index in (0..count).step_by(step) {
        let pixel = &rgba[index * 4..index * 4 + 4];
        seen += 1;
        if pixel[3] < 16 {
            continue;
        }
        visible += 1;
        let light = (pixel[0] as u32 * 3 + pixel[1] as u32 * 6 + pixel[2] as u32) / 10;
        brightest = brightest.max(light);
    }
    visible * 20 >= seen && brightest > 12
}

fn encode(
    width: u32,
    height: u32,
    pixels: Vec<u8>,
    max_width: u32,
    max_height: u32,
) -> Option<String> {
    use base64::Engine;
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let mut image = image::RgbaImage::from_raw(width, height, pixels)?;
        if image.width() > max_width || image.height() > max_height {
            image = image::DynamicImage::ImageRgba8(image)
                .resize(max_width, max_height, image::imageops::FilterType::Triangle)
                .into_rgba8();
        }
        let mut buffer = std::io::Cursor::new(Vec::new());
        image::write_buffer_with_format(
            &mut buffer,
            &image,
            image.width(),
            image.height(),
            image::ColorType::Rgba8,
            image::ImageFormat::Png,
        )
        .ok()?;
        Some(format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(buffer.into_inner())
        ))
    }))
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::{drawn_part, drawn_smaller, looks_real, scale_between, visible_part};
    use windows::Win32::Foundation::RECT;

    #[test]
    fn scaled_up_apps_are_taken_at_their_own_size() {
        let rect = |left, top, right, bottom| RECT {
            left,
            top,
            right,
            bottom,
        };
        // A 96 DPI app on a display at 150 %.
        assert_eq!(scale_between(96, 144), 1.5);
        assert_eq!(scale_between(144, 144), 1.0);
        assert_eq!(scale_between(144, 96), 1.0);
        assert_eq!(scale_between(0, 144), 1.0);
        // 1920 x 1200 on screen, with 7-pixel borders: drawn at 1280 x 800.
        let window = rect(-7, 0, 1913, 1207);
        let frame = rect(0, 0, 1906, 1200);
        assert_eq!(drawn_part(window, frame, 1.5), (1280, 805, 5, 0, 1271, 800));
        // Told apart by the picture: drawn into the top-left two thirds, the
        // rest black, or across the whole picture.
        let (w, h) = (300, 200);
        let mut corner = vec![0u8; (w * h * 4) as usize];
        for y in 0..134 {
            for x in 0..200 {
                let at = ((y * w + x) * 4) as usize;
                corner[at..at + 3].copy_from_slice(&[40, 90, 160]);
            }
        }
        assert!(drawn_smaller(&corner, w, h, 1.5));
        let full = vec![40u8; (w * h * 4) as usize];
        assert!(!drawn_smaller(&full, w, h, 1.5));
        // An app drawn at the display's scale: as before.
        assert_eq!(
            drawn_part(window, frame, 1.0),
            (1920, 1207, 7, 0, 1906, 1200)
        );
    }

    #[test]
    fn the_picture_is_the_visible_frame() {
        let rect = |left, top, right, bottom| RECT {
            left,
            top,
            right,
            bottom,
        };
        // A window with Windows 11's 7-pixel invisible borders.
        let window = rect(93, 0, 1293, 807);
        let frame = rect(100, 0, 1286, 800);
        assert_eq!(visible_part(window, frame), (7, 0, 1186, 800));
        // A maximized window reaches past the screen; its frame doesn't.
        let window = rect(-11, -11, 2571, 1531);
        let frame = rect(0, 0, 2560, 1520);
        assert_eq!(visible_part(window, frame), (11, 11, 2560, 1520));
        // No frame known: the whole window.
        let window = rect(0, 0, 800, 600);
        assert_eq!(visible_part(window, window), (0, 0, 800, 600));
        assert_eq!(visible_part(window, rect(0, 0, 0, 0)), (0, 0, 800, 600));
    }

    #[test]
    fn see_through_and_black_pictures_are_not_kept() {
        let clear = vec![0u8; 64 * 64 * 4];
        assert!(!looks_real(&clear));
        let black: Vec<u8> = (0..64 * 64).flat_map(|_| [0, 0, 0, 255]).collect();
        assert!(!looks_real(&black));
        let white: Vec<u8> = (0..64 * 64).flat_map(|_| [255, 255, 255, 255]).collect();
        assert!(looks_real(&white));
        // A dark page with a little text is a real picture.
        let mut page = black.clone();
        for index in (0..64 * 64).step_by(7) {
            page[index * 4..index * 4 + 3].copy_from_slice(&[200, 200, 200]);
        }
        assert!(looks_real(&page));
        // Mostly see-through with a sliver drawn: an app that hasn't drawn yet.
        let mut sliver = clear.clone();
        for index in 0..64 {
            sliver[index * 4..index * 4 + 4].copy_from_slice(&[255, 255, 255, 255]);
        }
        assert!(!looks_real(&sliver));
    }
}
