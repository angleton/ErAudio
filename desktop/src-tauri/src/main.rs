#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
use eraudio_desktop::capture::Capture;
#[cfg(windows)]
use eraudio_desktop::desktop_auth::{Credentials, DesktopAuth};
use eraudio_desktop::updates::{UpdateStager, download_client};
use eraudio_desktop_core::telemetry::{Event, Log, Metric};
use serde::Deserialize;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent, State, WindowEvent};
use tauri_plugin_updater::UpdaterExt;

#[cfg(windows)]
mod webview;
#[cfg(windows)]
mod titlebar;

struct Telemetry(Result<Arc<Log>, String>);
struct StartedAt(Instant);

#[cfg(windows)]
#[derive(Default)]
struct DesktopCapture(tauri::async_runtime::Mutex<Option<Capture>>);

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum FrontendEvent {
    PlaybackPlaying,
    PlaybackPaused,
    PlaybackEnded,
    PlaybackError,
    CaptureStarted,
    CaptureStopped,
    CaptureUnavailable,
    CaptureError,
    DesktopWarning,
    DesktopError,
}

impl From<FrontendEvent> for Event {
    fn from(value: FrontendEvent) -> Self {
        match value {
            FrontendEvent::PlaybackPlaying => Self::PlaybackPlaying,
            FrontendEvent::PlaybackPaused => Self::PlaybackPaused,
            FrontendEvent::PlaybackEnded => Self::PlaybackEnded,
            FrontendEvent::PlaybackError => Self::PlaybackError,
            FrontendEvent::CaptureStarted => Self::CaptureStarted,
            FrontendEvent::CaptureStopped => Self::CaptureStopped,
            FrontendEvent::CaptureUnavailable => Self::CaptureUnavailable,
            FrontendEvent::CaptureError => Self::CaptureError,
            FrontendEvent::DesktopWarning => Self::DesktopWarning,
            FrontendEvent::DesktopError => Self::DesktopError,
        }
    }
}

fn log_for(state: &Telemetry) -> Result<Arc<Log>, String> {
    state.0.as_ref().map(Arc::clone).map_err(Clone::clone)
}

#[tauri::command]
async fn desktop_event(state: State<'_, Telemetry>, event: FrontendEvent) -> Result<(), String> {
    let log = log_for(&state)?;
    tauri::async_runtime::spawn_blocking(move || log.write(event.into()))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn desktop_frontend_ready(
    state: State<'_, Telemetry>,
    started: State<'_, StartedAt>,
) -> Result<(), String> {
    let log = log_for(&state)?;
    let value =
        u64::try_from(started.0.elapsed().as_millis()).map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || log.write_metric(Metric::DomReadyMs, value))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn desktop_check_updates(
    app: tauri::AppHandle,
    stager: State<'_, UpdateStager>,
) -> Result<Option<String>, String> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;
    let version = app.package_info().version.to_string();
    stager.check(&updater, &download_client(&version)?).await
}

#[cfg(windows)]
fn check_desktop_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|error| error.to_string())?;
    if window.label() != "main"
        || url.scheme() != "https"
        || url.host_str() != Some("tauri.localhost")
        || url.port().is_some()
    {
        return Err("Desktop integration is unavailable for this window.".into());
    }
    Ok(())
}

#[cfg(windows)]
#[tauri::command]
fn desktop_capture_supported(window: tauri::WebviewWindow) -> Result<bool, String> {
    check_desktop_window(&window)?;
    Ok(true)
}

#[cfg(windows)]
#[tauri::command]
async fn desktop_capture_start(
    window: tauri::WebviewWindow,
    state: State<'_, DesktopCapture>,
) -> Result<(), String> {
    check_desktop_window(&window)?;
    let mut active = state.0.lock().await;
    if active.as_ref().is_some_and(Capture::is_finished) {
        let previous = active
            .take()
            .ok_or("Desktop audio capture state changed.")?;
        tauri::async_runtime::spawn_blocking(move || previous.stop())
            .await
            .map_err(|error| format!("Could not clean up desktop audio capture: {error}"))??;
    }
    if active.is_some() {
        return Err("Desktop audio capture is already running.".into());
    }
    let target = webview::verified_browser_process(&window).await?;
    let capture = tauri::async_runtime::spawn_blocking(move || Capture::start(target))
        .await
        .map_err(|error| format!("Could not start desktop audio capture: {error}"))??;
    *active = Some(capture);
    Ok(())
}

#[cfg(windows)]
#[tauri::command]
async fn desktop_capture_read(
    window: tauri::WebviewWindow,
    state: State<'_, DesktopCapture>,
    max_frames: usize,
) -> Result<tauri::ipc::Response, String> {
    check_desktop_window(&window)?;
    let active = state.0.lock().await;
    let capture = active
        .as_ref()
        .ok_or("Desktop audio capture is not running.")?;
    Ok(tauri::ipc::Response::new(capture.read(max_frames)?))
}

#[cfg(windows)]
#[tauri::command]
async fn desktop_capture_stop(
    window: tauri::WebviewWindow,
    state: State<'_, DesktopCapture>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Desktop audio capture is unavailable for this window.".into());
    }
    let mut active = state.0.lock().await;
    if let Some(capture) = active.take() {
        tauri::async_runtime::spawn_blocking(move || capture.stop())
            .await
            .map_err(|error| format!("Could not stop desktop audio capture: {error}"))??;
    }
    Ok(())
}

#[cfg(windows)]
#[tauri::command]
async fn desktop_titlebar_ready(window: tauri::WebviewWindow) -> Result<bool, String> {
    check_desktop_window(&window)?;
    titlebar::enable(&window).await?;
    Ok(true)
}

#[cfg(windows)]
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum SupportLink {
    Documentation,
    YoutubeSetup,
    Privacy,
}

#[cfg(windows)]
#[tauri::command]
fn desktop_open_support_link(
    window: tauri::WebviewWindow,
    link: SupportLink,
) -> Result<(), String> {
    check_desktop_window(&window)?;
    let url = match link {
        SupportLink::Documentation => "https://github.com/angleton/ErAudio#readme",
        SupportLink::YoutubeSetup => "https://github.com/angleton/ErAudio#youtube-api-setup",
        SupportLink::Privacy => "https://ericangleton.com/privacy.html",
    };
    eraudio_desktop::desktop_auth::open_browser(url)
}

#[cfg(windows)]
#[tauri::command]
async fn desktop_google_sign_in(
    auth: State<'_, DesktopAuth>,
    youtube: bool,
    remember: bool,
) -> Result<Credentials, String> {
    auth.sign_in(youtube, remember).await
}

#[cfg(windows)]
#[tauri::command]
async fn desktop_google_commit(auth: State<'_, DesktopAuth>) -> Result<(), String> {
    auth.commit().await
}

#[cfg(windows)]
#[tauri::command]
async fn desktop_google_refresh(
    auth: State<'_, DesktopAuth>,
) -> Result<Option<Credentials>, String> {
    auth.refresh().await
}

#[cfg(windows)]
#[tauri::command]
async fn desktop_google_sign_out(auth: State<'_, DesktopAuth>) -> Result<(), String> {
    auth.sign_out().await
}

fn main() {
    #[cfg(windows)]
    let _apartment = match webview::ComApartment::initialize() {
        Ok(apartment) => apartment,
        Err(error) => {
            webview::report_startup_error(&error);
            return;
        }
    };
    let started = Instant::now();
    let builder = tauri::Builder::default()
        .on_window_event(|window, event| {
            if window.label() != "main" || !matches!(event, WindowEvent::Resized(_)) {
                return;
            }
            match window.is_minimized() {
                Ok(true) => {
                    if let Some(webview) = window.get_webview_window("main") {
                        if let Err(error) =
                            webview.eval("window.dispatchEvent(new Event('eraudio-window-minimized'))")
                        {
                            eprintln!("Could not pause playback after minimizing: {error}");
                        }
                    }
                }
                Ok(false) => {}
                Err(error) => eprintln!("Could not check whether the window is minimized: {error}"),
            }
        })
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let result = app
                .get_webview_window("main")
                .ok_or_else(|| "the main window is unavailable".to_string())
                .and_then(|window| {
                    window.unminimize().map_err(|error| error.to_string())?;
                    window.show().map_err(|error| error.to_string())?;
                    window.set_focus().map_err(|error| error.to_string())
                });
            if let Err(error) = result {
                eprintln!("Could not restore the running ErAudio window: {error}");
                if let Some(state) = app.try_state::<Telemetry>() {
                    if let Ok(log) = log_for(&state) {
                        if let Err(log_error) = log.write(Event::DesktopWarning) {
                            eprintln!("Could not write desktop warning: {log_error}");
                        }
                    }
                }
            }
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(StartedAt(started))
        .manage(UpdateStager::default())
        .setup(|app| {
            let logging = std::env::current_exe()
                .and_then(|path| {
                    path.parent()
                        .map(|directory| directory.to_path_buf())
                        .ok_or_else(|| std::io::Error::other("executable has no parent directory"))
                })
                .and_then(|directory| Log::new(&directory))
                .and_then(|log| {
                    log.write_started(&app.package_info().version.to_string())?;
                    Ok(Arc::new(log))
                })
                .map_err(|error| error.to_string());
            app.manage(Telemetry(logging));
            let result = (|| -> Result<(), Box<dyn std::error::Error>> {
                let config = app
                    .config()
                    .app
                    .windows
                    .iter()
                    .find(|window| window.label == "main")
                    .ok_or("the main window configuration is unavailable")?;
                let builder = tauri::WebviewWindowBuilder::from_config(app, config)?;
                #[cfg(windows)]
                let builder = builder.with_environment(webview::exclusive_environment(
                    app.path().app_local_data_dir()?,
                )?);
                builder.build()?;
                Ok(())
            })();
            #[cfg(windows)]
            if let Err(error) = &result {
                webview::report_startup_error(error);
            }
            result
        });
    #[cfg(windows)]
    let builder = builder
        .manage(DesktopAuth::default())
        .manage(DesktopCapture::default())
        .invoke_handler(tauri::generate_handler![
            desktop_event,
            desktop_frontend_ready,
            desktop_check_updates,
            desktop_titlebar_ready,
            desktop_open_support_link,
            desktop_capture_supported,
            desktop_capture_start,
            desktop_capture_read,
            desktop_capture_stop,
            desktop_google_sign_in,
            desktop_google_commit,
            desktop_google_refresh,
            desktop_google_sign_out
        ]);
    #[cfg(not(windows))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        desktop_event,
        desktop_frontend_ready,
        desktop_check_updates
    ]);
    let app = builder
        .build(tauri::generate_context!())
        .expect("Could not start ErAudio Desktop");
    app.run(|handle, event| {
        if matches!(event, RunEvent::Exit) {
            let state = handle.state::<Telemetry>();
            if let Ok(log) = log_for(&state) {
                if let Err(error) = log.write(Event::Stopped) {
                    eprintln!("Could not write desktop shutdown log: {error}");
                }
            }
        }
    });
}
