use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings9;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DWMWA_CAPTION_BUTTON_BOUNDS, DWMWA_CAPTION_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE,
    DwmDefWindowProc, DwmExtendFrameIntoClientArea, DwmGetWindowAttribute, DwmSetWindowAttribute,
};
use windows::Win32::Graphics::Gdi::{
    BLACK_BRUSH, CombineRgn, CreateRectRgn, DeleteObject, FillRect, GetStockObject, HDC, HRGN,
    RDW_ERASE, RDW_FRAME, RDW_INVALIDATE, RDW_UPDATENOW, RGN_DIFF, RedrawWindow, SetWindowRgn,
};
use windows::Win32::UI::Controls::{MARGINS, STATE_SYSTEM_INVISIBLE};
use windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    GA_ROOT, GWL_STYLE, GetAncestor, GetClientRect, GetWindowLongPtrW, GetWindowRect, HTCAPTION,
    HTCLOSE, HTMAXBUTTON, HTMINBUTTON, HTTOP, IsZoomed, NCCALCSIZE_PARAMS, SIZE_MINIMIZED,
    SM_CXPADDEDBORDER, SM_CYSIZEFRAME, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    SWP_NOZORDER, SendMessageW, SetWindowPos, TITLEBARINFOEX, WM_ACTIVATE, WM_DPICHANGED,
    WM_DWMCOMPOSITIONCHANGED, WM_ERASEBKGND, WM_GETTITLEBARINFOEX, WM_NCCALCSIZE, WM_NCDESTROY,
    WM_NCHITTEST, WM_SIZE, WS_CAPTION,
};
use windows::core::Interface;

const SUBCLASS_ID: usize = 0xea02;
const TITLE_HEIGHT: i32 = 32;

fn title_height(dpi: u32) -> i32 {
    (TITLE_HEIGHT * dpi as i32 + 48) / 96
}

fn has_caption(hwnd: HWND) -> bool {
    unsafe { GetWindowLongPtrW(hwnd, GWL_STYLE) as u32 & WS_CAPTION.0 == WS_CAPTION.0 }
}

fn extend_frame(hwnd: HWND) -> windows::core::Result<()> {
    unsafe {
        DwmExtendFrameIntoClientArea(
            hwnd,
            &MARGINS {
                cyTopHeight: if has_caption(hwnd) {
                    title_height(GetDpiForWindow(hwnd))
                } else {
                    0
                },
                ..Default::default()
            },
        )
    }
}

struct Region(HRGN);

impl Drop for Region {
    fn drop(&mut self) {
        if !self.0.is_invalid() && !unsafe { DeleteObject(self.0.into()) }.as_bool() {
            eprintln!("Could not release a desktop title-area drawing region.");
        }
    }
}

fn expose_caption_buttons(hwnd: HWND, webview: HWND) -> windows::core::Result<()> {
    unsafe {
        if !has_caption(hwnd) {
            // Fullscreen has no caption buttons; restore the complete WebView surface.
            if SetWindowRgn(webview, None, true) == 0 {
                return Err(windows::core::Error::from_thread());
            }
            return Ok(());
        }
        let mut client = RECT::default();
        let mut window = RECT::default();
        let mut child = RECT::default();
        let mut buttons = RECT::default();
        GetClientRect(hwnd, &mut client)?;
        GetWindowRect(hwnd, &mut window)?;
        GetWindowRect(webview, &mut child)?;
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CAPTION_BUTTON_BOUNDS,
            std::ptr::addr_of_mut!(buttons).cast(),
            std::mem::size_of_val(&buttons) as u32,
        )?;
        let region = Region(CreateRectRgn(0, 0, client.right, client.bottom));
        let overlay = Region(CreateRectRgn(
            buttons.left + window.left - child.left,
            buttons.top + window.top - child.top,
            buttons.right + window.left - child.left,
            buttons.bottom + window.top - child.top,
        ));
        if region.0.is_invalid()
            || overlay.0.is_invalid()
            || CombineRgn(Some(region.0), Some(region.0), Some(overlay.0), RGN_DIFF).0 == 0
            || SetWindowRgn(webview, Some(region.0), true) == 0
        {
            return Err(windows::core::Error::from_thread());
        }
        // Windows owns the region after SetWindowRgn succeeds.
        std::mem::forget(region);
        RedrawWindow(
            Some(hwnd),
            None,
            None,
            RDW_INVALIDATE | RDW_ERASE | RDW_FRAME | RDW_UPDATENOW,
        )
        .ok()?;
        Ok(())
    }
}

fn top_hit_test(y: i32, top: i32, border: i32, height: i32, maximized: bool) -> Option<u32> {
    if y < top || y >= top + height {
        None
    } else if !maximized && y < top + border {
        Some(HTTOP)
    } else {
        Some(HTCAPTION)
    }
}

fn caption_button_hit_test(info: &TITLEBARINFOEX, x: i32, y: i32) -> Option<u32> {
    [(2, HTMINBUTTON), (3, HTMAXBUTTON), (5, HTCLOSE)]
        .into_iter()
        .find_map(|(index, hit)| {
            let button = info.rgrect[index];
            (info.rgstate[index] & STATE_SYSTEM_INVISIBLE.0 == 0
                && x >= button.left
                && x < button.right
                && y >= button.top
                && y < button.bottom)
                .then_some(hit)
        })
}

unsafe extern "system" fn frame_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    data: usize,
) -> LRESULT {
    unsafe {
        if message == WM_NCDESTROY {
            if !RemoveWindowSubclass(hwnd, Some(frame_proc), SUBCLASS_ID).as_bool() {
                eprintln!("Could not remove the desktop title-area subclass during shutdown.");
            }
            return DefSubclassProc(hwnd, message, wparam, lparam);
        }
        if message == WM_NCCALCSIZE {
            if !has_caption(hwnd) {
                return DefSubclassProc(hwnd, message, wparam, lparam);
            }
            let rect = if wparam.0 == 0 {
                lparam.0 as *mut RECT
            } else {
                std::ptr::addr_of_mut!((*(lparam.0 as *mut NCCALCSIZE_PARAMS)).rgrc[0])
            };
            let top = (*rect).top;
            DefSubclassProc(hwnd, message, wparam, lparam);
            // Keep Windows' side/bottom insets and maximized taskbar clearance.
            let dpi = GetDpiForWindow(hwnd);
            let border = GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi)
                + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
            (*rect).top = top + if IsZoomed(hwnd).as_bool() { border } else { 0 };
            return LRESULT(0);
        }
        if message == WM_ERASEBKGND {
            let mut client = RECT::default();
            if GetClientRect(hwnd, &mut client).is_ok()
                && FillRect(
                    HDC(wparam.0 as *mut std::ffi::c_void),
                    &client,
                    windows::Win32::Graphics::Gdi::HBRUSH(GetStockObject(BLACK_BRUSH).0),
                ) != 0
            {
                // Zero-alpha black lets DWM paint native buttons in the extended frame.
                return LRESULT(1);
            }
            eprintln!("Could not paint the desktop frame background.");
        }
        let mut result = LRESULT(0);
        // DWM owns the real caption buttons, including the Windows 11 Snap flyout.
        if DwmDefWindowProc(hwnd, message, wparam, lparam, &mut result).as_bool() {
            return result;
        }
        if matches!(
            message,
            WM_ACTIVATE | WM_DPICHANGED | WM_DWMCOMPOSITIONCHANGED | WM_SIZE
        ) {
            let result = DefSubclassProc(hwnd, message, wparam, lparam);
            if let Err(error) = extend_frame(hwnd) {
                eprintln!("Could not refresh the desktop title area: {error}");
            }
            if (message != WM_SIZE || wparam.0 != SIZE_MINIMIZED as usize)
                && let Err(error) =
                    expose_caption_buttons(hwnd, HWND(data as *mut std::ffi::c_void))
            {
                eprintln!("Could not expose the native desktop caption buttons: {error}");
            }
            return result;
        }
        if message == WM_NCHITTEST && has_caption(hwnd) {
            let mut rect = RECT::default();
            if GetWindowRect(hwnd, &mut rect).is_ok() {
                let dpi = GetDpiForWindow(hwnd);
                let border = GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi)
                    + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
                let x = (lparam.0 & 0xffff) as i16 as i32;
                let y = ((lparam.0 >> 16) & 0xffff) as i16 as i32;
                let maximized = IsZoomed(hwnd).as_bool();
                if maximized {
                    // DWM may decline the hit test over maximized caption buttons.
                    let mut info = TITLEBARINFOEX {
                        cbSize: std::mem::size_of::<TITLEBARINFOEX>() as u32,
                        ..Default::default()
                    };
                    SendMessageW(
                        hwnd,
                        WM_GETTITLEBARINFOEX,
                        None,
                        Some(LPARAM(std::ptr::addr_of_mut!(info) as isize)),
                    );
                    if let Some(hit) = caption_button_hit_test(&info, x, y) {
                        return LRESULT(hit as isize);
                    }
                }
                // Leave the side and corner resize hit tests to Windows.
                if x >= rect.left + border
                    && x < rect.right - border
                    && let Some(hit) =
                        top_hit_test(y, rect.top, border, title_height(dpi), maximized)
                {
                    return LRESULT(hit as isize);
                }
            } else {
                eprintln!("Could not inspect the desktop window for title-bar hit testing.");
            }
        }
        DefSubclassProc(hwnd, message, wparam, lparam)
    }
}

pub async fn enable(window: &tauri::WebviewWindow) -> Result<(), String> {
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    window
        .with_webview(move |webview| {
            let result = (|| -> Result<(), String> {
                unsafe {
                    let mut hwnd = HWND::default();
                    webview.controller().ParentWindow(&mut hwnd)
                        .map_err(|error| format!("Could not identify the WebView2 parent window: {error}"))?;
                    let webview_hwnd = hwnd;
                    let hwnd = GetAncestor(hwnd, GA_ROOT);
                    if hwnd == webview_hwnd {
                        return Err("WebView2 does not have a separate host window for native caption buttons.".into());
                    }
                    let browser = webview.controller().CoreWebView2()
                        .map_err(|error| format!("Could not inspect WebView2: {error}"))?;
                    let settings: ICoreWebView2Settings9 = browser.Settings()
                        .and_then(|settings| settings.cast())
                        .map_err(|error| format!("WebView2 draggable-region settings are unavailable: {error}"))?;
                    settings.SetIsNonClientRegionSupportEnabled(true)
                        .map_err(|error| format!("Could not enable native draggable regions: {error}"))?;
                    let dark = 1i32;
                    DwmSetWindowAttribute(
                        hwnd,
                        DWMWA_USE_IMMERSIVE_DARK_MODE,
                        std::ptr::addr_of!(dark).cast(),
                        std::mem::size_of_val(&dark) as u32,
                    ).map_err(|error| format!("Could not configure the native caption buttons: {error}"))?;
                    // COLORREF is 0x00BBGGRR; matches #desktop-titlebar in desktop.css.
                    let color = COLORREF(0x002f2727);
                    DwmSetWindowAttribute(
                        hwnd,
                        DWMWA_CAPTION_COLOR,
                        std::ptr::addr_of!(color).cast(),
                        std::mem::size_of_val(&color) as u32,
                    ).map_err(|error| format!("Could not match the native desktop title-area color: {error}"))?;
                    SetWindowSubclass(hwnd, Some(frame_proc), SUBCLASS_ID, webview_hwnd.0 as usize).ok()
                        .map_err(|error| format!("Could not install native title-area handling: {error}"))?;
                    let result = extend_frame(hwnd).and_then(|()| SetWindowPos(
                        hwnd, None, 0, 0, 0, 0,
                        SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                    )).and_then(|()| expose_caption_buttons(hwnd, webview_hwnd));
                    if result.is_err() {
                        if !RemoveWindowSubclass(hwnd, Some(frame_proc), SUBCLASS_ID).as_bool() {
                            eprintln!("Could not remove the desktop title-area subclass after setup failed.");
                        }
                        if SetWindowRgn(webview_hwnd, None, true) == 0 {
                            eprintln!("Could not restore the full desktop WebView region.");
                        }
                        if let Err(error) = DwmExtendFrameIntoClientArea(hwnd, &MARGINS::default()) {
                            eprintln!("Could not restore the standard desktop frame: {error}");
                        }
                        if let Err(error) = SetWindowPos(
                            hwnd, None, 0, 0, 0, 0,
                            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                        ) {
                            eprintln!("Could not restore the standard desktop window layout: {error}");
                        }
                    }
                    result.map_err(|error| format!("Could not extend the desktop frame: {error}"))
                }
            })();
            if sender.send(result).is_err() {
                eprintln!("Could not report the desktop title-area setup result.");
            }
        })
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        // A delayed setup must not replace the frame after the frontend reports a fallback.
        receiver
            .recv()
            .map_err(|error| format!("Could not configure the desktop title area: {error}"))?
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_hit_testing_preserves_resize_and_caption_at_multiple_dpis() {
        for dpi in [96, 144, 192] {
            let height = title_height(dpi);
            let border = 8 * dpi as i32 / 96;
            for top in [-100, 0, 300] {
                assert_eq!(top_hit_test(top - 1, top, border, height, false), None);
                assert_eq!(top_hit_test(top, top, border, height, false), Some(HTTOP));
                assert_eq!(
                    top_hit_test(top + border, top, border, height, false),
                    Some(HTCAPTION)
                );
                assert_eq!(
                    top_hit_test(top, top, border, height, true),
                    Some(HTCAPTION)
                );
                assert_eq!(top_hit_test(top + height, top, border, height, false), None);
            }
        }
    }

    #[test]
    fn caption_button_fallback_uses_visible_windows_button_bounds() {
        let mut info = TITLEBARINFOEX::default();
        info.rgrect[2] = RECT {
            left: -150,
            top: 0,
            right: -100,
            bottom: 30,
        };
        info.rgrect[3] = RECT {
            left: -100,
            top: 0,
            right: -50,
            bottom: 30,
        };
        info.rgrect[5] = RECT {
            left: -50,
            top: 0,
            right: 0,
            bottom: 30,
        };

        assert_eq!(caption_button_hit_test(&info, -125, 10), Some(HTMINBUTTON));
        assert_eq!(caption_button_hit_test(&info, -100, 0), Some(HTMAXBUTTON));
        assert_eq!(caption_button_hit_test(&info, -50, 29), Some(HTCLOSE));
        assert_eq!(caption_button_hit_test(&info, 0, 10), None);
        assert_eq!(caption_button_hit_test(&info, -75, 30), None);
        info.rgstate[3] = STATE_SYSTEM_INVISIBLE.0;
        assert_eq!(caption_button_hit_test(&info, -75, 10), None);
        assert_eq!(
            caption_button_hit_test(&TITLEBARINFOEX::default(), 0, 0),
            None
        );
    }
}
