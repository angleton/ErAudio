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
                    .set_read_timeout(Some(Duration::from_secs(5)))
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
                    let body = serde_json::json!({
                        "version": "0.1.1",
                        "url": format!("{server_url}/installer"),
                        "signature": SIGNATURE,
                    })
                    .to_string()
                    .into_bytes();
                    let length = body.len();
                    ("200 OK", body, length)
                } else if request.starts_with("GET /installer ") {
                    state.downloads += 1;
                    let body = if state.corrupt {
                        b"corrupted installer".to_vec()
                    } else {
                        PACKAGE.to_vec()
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
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    drop(download_client("0.1.0").unwrap());
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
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

#[tokio::main]
async fn main() {
    Desktop::cucumber()
        .max_concurrent_scenarios(1)
        .run("tests/features/updates.feature")
        .await;
}
