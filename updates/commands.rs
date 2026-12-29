use eraudio_desktop::updates::{UpdateStager, download_client};
use std::time::Duration;
use tauri::State;
use tauri_plugin_updater::UpdaterExt;

#[tauri::command]
pub async fn desktop_check_updates(
    app: tauri::AppHandle,
    stager: State<'_, UpdateStager>,
) -> Result<Option<String>, String> {
    let updater = app
        .updater_builder()
        // Tauri hides the window before launch by default. Keep it usable if
        // launch fails; there are no tray icons requiring pre-exit cleanup.
        .on_before_exit(|| {})
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;
    let version = app.package_info().version.to_string();
    stager.check(&updater, &download_client(&version)?).await
}

#[cfg(windows)]
#[tauri::command]
pub fn desktop_app_version(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<String, String> {
    crate::check_desktop_window(&window)?;
    Ok(app.package_info().version.to_string())
}

#[cfg(windows)]
#[tauri::command]
pub async fn desktop_install_update(
    window: tauri::WebviewWindow,
    stager: State<'_, UpdateStager>,
    version: String,
) -> Result<(), String> {
    crate::check_desktop_window(&window)?;
    stager.install(&version).await
}
