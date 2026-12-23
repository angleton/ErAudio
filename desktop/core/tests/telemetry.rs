use cucumber::{given, then, when, World};
use eraudio_desktop_core::telemetry::{Event, Log, Metric};
use std::fs;
use tempfile::TempDir;

#[derive(Debug, Default, World)]
struct Desktop {
    install: Option<TempDir>,
    log: Option<Log>,
    failed: bool,
}

#[given("a writable installation")]
fn writable(world: &mut Desktop) {
    let install = tempfile::tempdir().unwrap();
    world.log = Some(Log::new(install.path()).unwrap());
    world.install = Some(install);
}

#[given("a writable installation with small log limits")]
fn writable_small(world: &mut Desktop) {
    let install = tempfile::tempdir().unwrap();
    world.log = Some(Log::with_limits(install.path(), 256, 2).unwrap());
    world.install = Some(install);
}

#[given("the logs location is not a directory")]
fn blocked(world: &mut Desktop) {
    let install = tempfile::tempdir().unwrap();
    fs::write(install.path().join("logs"), b"not a directory").unwrap();
    world.install = Some(install);
}

#[when("the desktop starts and playback begins")]
fn playback(world: &mut Desktop) {
    let log = world.log.as_ref().unwrap();
    log.write_started("0.1.0").unwrap();
    log.write(Event::PlaybackPlaying).unwrap();
}

#[when("many desktop events are recorded")]
fn many(world: &mut Desktop) {
    for _ in 0..100 {
        world.log.as_ref().unwrap().write(Event::Started).unwrap();
    }
}

#[when("desktop logging starts")]
fn start(world: &mut Desktop) {
    world.failed = Log::new(world.install.as_ref().unwrap().path()).is_err();
}

#[when("the desktop reports its frontend startup time")]
fn performance(world: &mut Desktop) {
    world.log.as_ref().unwrap().write_metric(Metric::DomReadyMs, 123).unwrap();
}

#[then("both events appear in the installation logs")]
fn recorded(world: &mut Desktop) {
    let data = fs::read_to_string(world.install.as_ref().unwrap().path().join("logs/desktop.jsonl")).unwrap();
    let events: Vec<serde_json::Value> = data.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0]["event"], "started");
    assert_eq!(events[0]["app_version"], "0.1.0");
    assert_eq!(events[1]["event"], "playback_playing");
}

#[then("the records contain no video details or audio")]
fn no_private_details(world: &mut Desktop) {
    let data = fs::read_to_string(world.install.as_ref().unwrap().path().join("logs/desktop.jsonl")).unwrap();
    for line in data.lines() {
        let record: serde_json::Value = serde_json::from_str(line).unwrap();
        let keys = record.as_object().unwrap();
        assert!(keys.len() == 2 || keys.len() == 3 && keys.contains_key("app_version"));
        assert!(keys.contains_key("event"));
        assert!(keys.contains_key("timestamp_unix_ms"));
    }
}

#[then("the startup event includes the application version")]
fn version_recorded(world: &mut Desktop) {
    let data = fs::read_to_string(world.install.as_ref().unwrap().path().join("logs/desktop.jsonl")).unwrap();
    let startup: serde_json::Value = serde_json::from_str(data.lines().next().unwrap()).unwrap();
    assert_eq!(startup["app_version"], "0.1.0");
}

#[then("the number and size of log files remain bounded")]
fn bounded(world: &mut Desktop) {
    let dir = world.install.as_ref().unwrap().path().join("logs");
    let files: Vec<_> = fs::read_dir(dir).unwrap().map(Result::unwrap)
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "jsonl"))
        .collect();
    assert_eq!(files.len(), 3);
    assert!(files.iter().all(|entry| entry.metadata().unwrap().len() <= 256));
}

#[then("logging reports a failure")]
fn failure(world: &mut Desktop) {
    assert!(world.failed);
}

#[then("the frontend startup measurement is recorded without video details")]
fn performance_recorded(world: &mut Desktop) {
    let data = fs::read_to_string(world.install.as_ref().unwrap().path().join("logs/desktop.jsonl")).unwrap();
    let record: serde_json::Value = serde_json::from_str(data.trim()).unwrap();
    assert_eq!(record["metric"], "dom_ready_ms");
    assert_eq!(record["value"], 123);
    assert_eq!(record.as_object().unwrap().len(), 3);
}

#[tokio::main]
async fn main() {
    Desktop::run("tests/features").await;
}
