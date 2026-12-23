use eraudio_desktop::process_target::ProcessTarget;
use std::marker::PhantomData;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::mpsc;
use std::time::Duration;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    CreateCoreWebView2EnvironmentWithOptions, ICoreWebView2Environment,
    ICoreWebView2EnvironmentOptions,
};
use webview2_com::{CoreWebView2EnvironmentOptions, CreateCoreWebView2EnvironmentCompletedHandler};
use windows::core::{HSTRING, PCWSTR};

pub struct ComApartment(PhantomData<Rc<()>>);

impl ComApartment {
    pub fn initialize() -> windows::core::Result<Self> {
        use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
        Ok(Self(PhantomData))
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe { windows::Win32::System::Com::CoUninitialize() };
    }
}

pub fn report_startup_error(error: &dyn std::fmt::Display) {
    use windows::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};
    let message = HSTRING::from(format!("ErAudio could not start: {error}"));
    let title = HSTRING::from("ErAudio Desktop");
    unsafe {
        MessageBoxW(None, &message, &title, MB_OK | MB_ICONERROR);
    }
}

pub fn exclusive_environment(
    data_directory: PathBuf,
) -> Result<ICoreWebView2Environment, Box<dyn std::error::Error>> {
    std::fs::create_dir_all(&data_directory)?;
    let options = CoreWebView2EnvironmentOptions::default();
    let (sender, receiver) = mpsc::channel();
    unsafe {
        options.set_exclusive_user_data_folder_access(true);
        options.set_additional_browser_arguments(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required".to_string(),
        );
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            &HSTRING::from(data_directory.as_path()),
            &ICoreWebView2EnvironmentOptions::from(options),
            &CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(
                move |result, environment| {
                    let result = result.map_err(|error| error.to_string()).and_then(|_| {
                        environment.ok_or_else(|| "WebView2 returned no environment".to_string())
                    });
                    sender.send(result).map_err(|_| {
                        windows::core::Error::from(windows::Win32::Foundation::E_UNEXPECTED)
                    })
                },
            )),
        )?;
    }
    webview2_com::wait_with_pump(receiver)?.map_err(Into::into)
}

pub async fn verified_browser_process(
    window: &tauri::WebviewWindow,
) -> Result<ProcessTarget, String> {
    let (sender, receiver) = mpsc::sync_channel(1);
    window
        .with_webview(move |webview| {
            let result: Result<u32, String> = (|| {
                let browser = unsafe { webview.controller().CoreWebView2() }
                    .map_err(|error| format!("Could not inspect WebView2: {error}"))?;
                let mut id = 0;
                unsafe { browser.BrowserProcessId(&mut id) }
                    .map_err(|error| format!("Could not identify the WebView2 browser: {error}"))?;
                Ok(id)
            })();
            if sender.send(result).is_err() {
                eprintln!("Could not report the WebView2 browser process.");
            }
        })
        .map_err(|error| format!("Could not inspect the desktop WebView: {error}"))?;
    let id = tauri::async_runtime::spawn_blocking(move || {
        receiver
            .recv_timeout(Duration::from_secs(5))
            .map_err(|error| format!("Could not inspect the WebView2 browser process: {error}"))?
    })
    .await
    .map_err(|error| format!("Could not inspect the WebView2 browser process: {error}"))??;
    ProcessTarget::verified_descendant(id, std::process::id())
}

#[cfg(test)]
mod tests {
    #[test]
    fn creates_an_exclusive_environment() {
        let _apartment = super::ComApartment::initialize().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let result = super::exclusive_environment(directory.path().to_path_buf());
        assert!(result.is_ok(), "{:?}", result.as_ref().err());
        drop(result);
    }
}
