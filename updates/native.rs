use std::{sync::Arc, time::Duration};
use tauri::async_runtime::Mutex;
use tauri_plugin_updater::{Update, Updater};

const MAX_UPDATE_BYTES: usize = 128 * 1024 * 1024;

struct StagedUpdate {
    update: Update,
    bytes: Vec<u8>,
}

#[derive(Default)]
pub struct UpdateStager {
    staged: Arc<Mutex<Option<StagedUpdate>>>,
}

impl UpdateStager {
    pub async fn check(
        &self,
        updater: &Updater,
        client: &reqwest::Client,
    ) -> Result<Option<String>, String> {
        let mut staged = self.staged.lock().await;
        let update = updater.check().await.map_err(|error| error.to_string())?;
        let Some(update) = update else {
            *staged = None;
            return Ok(None);
        };
        if let Some(existing) = staged.as_ref() {
            if existing.update.version == update.version
                && existing.update.signature == update.signature
                && existing.update.download_url == update.download_url
            {
                if let Err(error) = existing.update.verify(&existing.bytes) {
                    *staged = None;
                    return Err(format!("Staged update verification failed: {error}"));
                }
                return Ok(Some(existing.update.version.clone()));
            }
        }

        let bytes = download(&update, client).await?;
        update
            .verify(&bytes)
            .map_err(|error| format!("Update verification failed: {error}"))?;
        let version = update.version.clone();
        *staged = Some(StagedUpdate { update, bytes });
        Ok(Some(version))
    }

    pub async fn install(&self, version: &str) -> Result<(), String> {
        let staged = Arc::clone(&self.staged);
        let version = version.to_owned();
        tauri::async_runtime::spawn_blocking(move || {
            let staged = staged.blocking_lock();
            let candidate = staged
                .as_ref()
                .ok_or("No desktop update is ready to install.")?;
            if candidate.update.version != version {
                return Err(
                    "The ready desktop update has changed. Check for updates again.".into(),
                );
            }
            candidate
                .update
                .install(&candidate.bytes)
                .map_err(|error| format!("The desktop update installer failed to start: {error}"))
        })
        .await
        .map_err(|error| format!("The desktop update installer failed to start: {error}"))?
    }
}

pub fn ensure_tls_provider() -> Result<(), String> {
    // Match the provider used by the Tauri updater until it changes its TLS backend.
    #[allow(deprecated)]
    let provider = rustls::crypto::ring::default_provider();
    if rustls::crypto::CryptoProvider::get_default().is_none()
        && provider.install_default().is_err()
        && rustls::crypto::CryptoProvider::get_default().is_none()
    {
        return Err("Could not initialize the TLS provider.".into());
    }
    Ok(())
}

pub fn download_client(version: &str) -> Result<reqwest::Client, String> {
    ensure_tls_provider()?;
    reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(300))
        .user_agent(format!("ErAudio-Desktop/{version}"))
        .build()
        .map_err(|error| error.without_url().to_string())
}

async fn download(update: &Update, client: &reqwest::Client) -> Result<Vec<u8>, String> {
    let mut response = client
        .get(update.download_url.clone())
        .send()
        .await
        .map_err(|error| error.without_url().to_string())?
        .error_for_status()
        .map_err(|error| error.without_url().to_string())?;
    if response
        .content_length()
        .is_some_and(|size| size > MAX_UPDATE_BYTES as u64)
    {
        return Err("Update package exceeds the download size limit.".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| error.without_url().to_string())?
    {
        if chunk.len() > MAX_UPDATE_BYTES - bytes.len() {
            return Err("Update package exceeds the download size limit.".into());
        }
        bytes
            .try_reserve(chunk.len())
            .map_err(|error| format!("Could not allocate update download: {error}"))?;
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
