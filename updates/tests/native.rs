use cucumber::{World, given, then, when};
use eraudio_desktop::updates::{UpdateStager, download_client};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::{Updater, UpdaterExt};

const PACKAGE: &[u8] = b"ErAudio updater test package.\r\n";
const PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDE3Qjg0QjYwNTU0OTI3MzEKUldReEowbFZZRXU0RjhkT2g0aTdERWhnck1VN1NrUGtvdld5WEFRTG13aFJaNHppM3c4dCtQWmIK";
const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVReEowbFZZRXU0RjVtMnROc1BSdDVkd2F1RzMrYTlJVUdDNVpEMS8yT0VsaW1qM20rRlN1T05WbjJrdCs0eWtNM1ZPa2dIU1grWkdZMkxvTDdRdnNPdzNWMkZLaCtrR0FrPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3OTcwMDg5CWZpbGU6ZGVza3RvcC11cGRhdGUtdGVzdC1wYXlsb2FkCXZlcnNpb246MC4xLjEKT3JhWm1XM29zU21yZlI2SzlUT1ZUNVR1UmtCcitIMm15dzRPZGNUSzdQS0cwbm0vc0VPSStYYWFiM29RWXhtbkg5a2tmQkFnRElKVXZIZmZTb0crQnc9PQo=";

#[derive(Default)]
struct ServiceState {
    corrupt: bool,
    unavailable: bool,
    oversized: bool,
    feed_requests: usize,
    downloads: usize,
}

struct Service {
    url: String,
    state: Arc<Mutex<ServiceState>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Service {
    fn start() -> Self {
        Self::with_package(
            PACKAGE.to_vec(),
            SIGNATURE.to_owned(),
            "0.1.1".to_owned(),
            false,
        )
    }

    fn with_package(
        package: Vec<u8>,
        signature: String,
        version: String,
        static_feed: bool,
    ) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(Mutex::new(ServiceState::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let server_state = Arc::clone(&state);
        let server_stop = Arc::clone(&stop);
        let server_url = url.clone();
        let thread = thread::spawn(move || {
            while !server_stop.load(Ordering::Relaxed) {
                let (mut stream, _) = match listener.accept() {
                    Ok(connection) => connection,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(error) => panic!("Test update service failed: {error}"),
                };
                stream
                    .set_read_timeout(Some(Duration::from_secs(30)))
                    .unwrap();
                let mut request = Vec::new();
                let mut buffer = [0; 1024];
                while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                    let read = stream.read(&mut buffer).unwrap();
                    if read == 0 {
                        break;
                    }
                    request.extend_from_slice(&buffer[..read]);
                }
                let request = String::from_utf8_lossy(&request);
                let mut state = server_state.lock().unwrap();
                let (status, body, length) = if state.unavailable {
                    ("503 Service Unavailable", Vec::new(), 0)
                } else if request.starts_with("GET /feed ") {
                    state.feed_requests += 1;
                    let platform = serde_json::json!({
                        "url": format!("{server_url}/installer"), "signature": signature,
                    });
                    let body = if static_feed {
                        serde_json::json!({ "version": version, "platforms": { "windows-x86_64": platform } })
                    } else {
                        serde_json::json!({ "version": version, "url": platform["url"], "signature": platform["signature"] })
                    }
                    .to_string()
                    .into_bytes();
                    let length = body.len();
                    ("200 OK", body, length)
                } else if request.starts_with("GET /installer ") {
                    state.downloads += 1;
                    let body = if state.corrupt {
                        b"corrupted installer".to_vec()
                    } else {
                        package.clone()
                    };
                    let length = if state.oversized {
                        128 * 1024 * 1024 + 1
                    } else {
                        body.len()
                    };
                    ("200 OK", body, length)
                } else {
                    ("404 Not Found", Vec::new(), 0)
                };
                drop(state);
                let header = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {length}\r\nConnection: close\r\nContent-Type: application/json\r\n\r\n"
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        Self {
            url,
            state,
            stop,
            thread: Some(thread),
        }
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            thread.join().unwrap();
        }
    }
}

#[derive(Default, World)]
struct Desktop {
    service: Option<Service>,
    app: Option<tauri::App<MockRuntime>>,
    updater: Option<Updater>,
    client: Option<reqwest::Client>,
    stager: UpdateStager,
    result: Option<Result<Option<String>, String>>,
    install_result: Option<Result<(), String>>,
}

impl std::fmt::Debug for Desktop {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Desktop")
            .field("result", &self.result)
            .finish()
    }
}

#[given("the update service has a signed installer")]
fn service(world: &mut Desktop) {
    let service = Service::start();
    let mut context = mock_context(noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".into(),
        serde_json::json!({
            "pubkey": PUBLIC_KEY,
            "endpoints": [format!("{}/feed", service.url)],
            "dangerousInsecureTransportProtocol": true,
            "requireSignedVersion": true,
        }),
    );
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let updater = app
        .updater_builder()
        .target("test")
        .no_proxy()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap();
    drop(download_client("0.1.0").unwrap());
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap();
    world.service = Some(service);
    world.app = Some(app);
    world.updater = Some(updater);
    world.client = Some(client);
}

#[given("the installer download is corrupted")]
fn corrupt(world: &mut Desktop) {
    world
        .service
        .as_ref()
        .unwrap()
        .state
        .lock()
        .unwrap()
        .corrupt = true;
}

#[given("the installer is larger than the download limit")]
fn oversized(world: &mut Desktop) {
    world
        .service
        .as_ref()
        .unwrap()
        .state
        .lock()
        .unwrap()
        .oversized = true;
}

#[given("the production download client is used")]
fn production_client(world: &mut Desktop) {
    world.client = Some(download_client("0.1.0").unwrap());
}

#[when("the update service temporarily fails")]
fn unavailable(world: &mut Desktop) {
    world
        .service
        .as_ref()
        .unwrap()
        .state
        .lock()
        .unwrap()
        .unavailable = true;
}

#[when("the update service recovers")]
fn recovered(world: &mut Desktop) {
    world
        .service
        .as_ref()
        .unwrap()
        .state
        .lock()
        .unwrap()
        .unavailable = false;
}

#[when("the installer download is repaired")]
fn repaired(world: &mut Desktop) {
    world
        .service
        .as_ref()
        .unwrap()
        .state
        .lock()
        .unwrap()
        .corrupt = false;
}

#[when("the desktop checks for updates")]
async fn check(world: &mut Desktop) {
    world.result = Some(
        world
            .stager
            .check(
                world.updater.as_ref().unwrap(),
                world.client.as_ref().unwrap(),
            )
            .await,
    );
}

#[when("the desktop checks for updates twice")]
async fn check_twice(world: &mut Desktop) {
    check(world).await;
    assert!(
        matches!(world.result, Some(Ok(Some(_)))),
        "first check failed: {:?}",
        world.result
    );
    check(world).await;
}

#[when("the desktop tries to install an update before one is ready")]
async fn install_without_update(world: &mut Desktop) {
    world.install_result = Some(world.stager.install("0.1.1").await);
}

#[when("the desktop tries to install a different version")]
async fn install_different_version(world: &mut Desktop) {
    world.install_result = Some(world.stager.install("0.1.2").await);
}

#[when("the desktop tries to install the test package")]
async fn install_test_package(world: &mut Desktop) {
    world.install_result = Some(world.stager.install("0.1.1").await);
}

#[when("the release verifier checks the signed test installer")]
async fn verify_test_release(world: &mut Desktop) {
    world.result = Some(
        verify_release(
            PACKAGE.to_vec(),
            SIGNATURE.to_owned(),
            "0.1.1".to_owned(),
            PUBLIC_KEY,
        )
        .await,
    );
}

#[when("the release verifier checks the wrong signing key")]
async fn verify_wrong_key(world: &mut Desktop) {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../../desktop/src-tauri/tauri.conf.json")).unwrap();
    world.result = Some(
        verify_release(
            PACKAGE.to_vec(),
            SIGNATURE.to_owned(),
            "0.1.1".to_owned(),
            config["plugins"]["updater"]["pubkey"].as_str().unwrap(),
        )
        .await,
    );
}

#[when("the release verifier checks the wrong signed version")]
async fn verify_wrong_signed_version(world: &mut Desktop) {
    world.result = Some(
        verify_release(
            PACKAGE.to_vec(),
            SIGNATURE.to_owned(),
            "0.1.2".to_owned(),
            PUBLIC_KEY,
        )
        .await,
    );
}

#[then("installation is rejected because no update is ready")]
fn no_update(world: &mut Desktop) {
    assert!(
        world
            .install_result
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap_err()
            .contains("No desktop update is ready")
    );
}

#[then("installation is rejected because the version changed")]
fn wrong_version(world: &mut Desktop) {
    assert!(
        world
            .install_result
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap_err()
            .contains("update has changed")
    );
}

#[then("the invalid installer format is reported")]
fn invalid_installer(world: &mut Desktop) {
    let error = world.install_result.as_ref().unwrap().as_ref().unwrap_err();
    assert!(error.contains("installer failed to start"), "{error}");
}

#[then("the signed installer is ready")]
fn ready(world: &mut Desktop) {
    assert_eq!(
        world.result.as_ref().unwrap().as_ref().unwrap().as_deref(),
        Some("0.1.1")
    );
}

#[then("the update check fails")]
fn failed(world: &mut Desktop) {
    assert!(world.result.as_ref().unwrap().is_err());
}

#[then("the update is rejected because its signature is invalid")]
fn invalid_signature(world: &mut Desktop) {
    let error = world.result.as_ref().unwrap().as_ref().unwrap_err();
    assert!(error.contains("Update verification failed:"), "{error}");
}

#[then("the update is rejected because it exceeds the size limit")]
fn exceeds_limit(world: &mut Desktop) {
    let error = world.result.as_ref().unwrap().as_ref().unwrap_err();
    assert!(error.contains("exceeds the download size limit"), "{error}");
}

#[then("the feed was checked without downloading the installer")]
fn checked_without_downloading(world: &mut Desktop) {
    let state = world.service.as_ref().unwrap().state.lock().unwrap();
    assert_eq!(state.feed_requests, 1);
    assert_eq!(state.downloads, 0);
}

#[then("the installer was downloaded once")]
fn once(world: &mut Desktop) {
    assert_eq!(
        world
            .service
            .as_ref()
            .unwrap()
            .state
            .lock()
            .unwrap()
            .downloads,
        1
    );
}

#[then("the installer was downloaded twice")]
fn twice(world: &mut Desktop) {
    assert_eq!(
        world
            .service
            .as_ref()
            .unwrap()
            .state
            .lock()
            .unwrap()
            .downloads,
        2
    );
}

async fn verify_release(
    package: Vec<u8>,
    signature: String,
    version: String,
    public_key: &str,
) -> Result<Option<String>, String> {
    drop(download_client("0.1.0")?);
    let service = Service::with_package(package, signature, version, true);
    let mut context = mock_context(noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".into(),
        serde_json::json!({
            "pubkey": public_key,
            "endpoints": [format!("{}/feed", service.url)],
            "dangerousInsecureTransportProtocol": true,
            "requireSignedVersion": true,
        }),
    );
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let updater = app
        .updater_builder()
        .target("windows-x86_64")
        .no_proxy()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    UpdateStager::default().check(&updater, &client).await
}

async fn verify_published_release() -> Result<Option<String>, String> {
    let client = download_client("0.1.0")?;
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../../desktop/src-tauri/tauri.conf.json")).unwrap();
    let mut context = mock_context(noop_assets());
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), config["plugins"]["updater"].clone());
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let updater = app
        .updater_builder()
        .target("windows-x86_64")
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap();
    UpdateStager::default().check(&updater, &client).await
}

#[tokio::main]
async fn main() {
    if let Some(version) = std::env::var_os("ERAUDIO_VERIFY_PUBLISHED_UPDATE_VERSION") {
        let version = version
            .into_string()
            .expect("The expected version must be valid text");
        let verified = verify_published_release()
            .await
            .expect("Could not check, download, and verify the published desktop update");
        assert_eq!(verified.as_deref(), Some(version.as_str()));
        println!(
            "Published update checked, downloaded over HTTPS, and signature/version verified."
        );
        return;
    }
    if let Some(installer) = std::env::var_os("ERAUDIO_VERIFY_UPDATE_INSTALLER") {
        let signature_path = std::env::var_os("ERAUDIO_VERIFY_UPDATE_SIGNATURE")
            .expect("ERAUDIO_VERIFY_UPDATE_SIGNATURE is required");
        let version = std::env::var("ERAUDIO_VERIFY_UPDATE_VERSION")
            .expect("ERAUDIO_VERIFY_UPDATE_VERSION is required");
        let package = std::fs::read(installer).expect("Could not read the installer");
        let signature =
            std::fs::read_to_string(signature_path).expect("Could not read the signature");
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../desktop/src-tauri/tauri.conf.json")).unwrap();
        let verified = verify_release(
            package,
            signature.trim().to_owned(),
            version.clone(),
            config["plugins"]["updater"]["pubkey"].as_str().unwrap(),
        )
        .await
        .expect("Release signature does not match the configured updater key and version");
        assert_eq!(verified.as_deref(), Some(version.as_str()));
        println!("Installer signature and version verified with the configured updater key.");
        return;
    }
    Desktop::cucumber()
        .max_concurrent_scenarios(1)
        .run(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../updates/tests/updates.feature"
        ))
        .await;
}
