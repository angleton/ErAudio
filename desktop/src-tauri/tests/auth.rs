use cucumber::{World, given, then, when};
use eraudio_desktop::auth::{Authorization, AuthorizationAttempt};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::thread;
use std::time::Duration;

#[derive(Default, World)]
struct Desktop {
    attempt: Option<AuthorizationAttempt>,
    url: Option<reqwest::Url>,
    result: Option<Result<Authorization, String>>,
}

impl std::fmt::Debug for Desktop {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Desktop").finish_non_exhaustive()
    }
}

fn start(world: &mut Desktop, youtube: bool) {
    let attempt = AuthorizationAttempt::new(youtube).unwrap();
    world.url = Some(reqwest::Url::parse(attempt.url()).unwrap());
    world.attempt = Some(attempt);
}

#[given("desktop sign-in is started for listening history")]
fn history(world: &mut Desktop) {
    start(world, false);
}

#[given("desktop sign-in is started with YouTube access")]
fn youtube(world: &mut Desktop) {
    start(world, true);
}

fn param(world: &Desktop, name: &str) -> String {
    world
        .url
        .as_ref()
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == name)
        .unwrap()
        .1
        .into_owned()
}

#[then("the authorization request uses a loopback callback and PKCE")]
fn authorization_request(world: &mut Desktop) {
    let url = world.url.as_ref().unwrap();
    assert_eq!(url.scheme(), "https");
    assert_eq!(url.host_str(), Some("accounts.google.com"));
    assert_eq!(param(world, "code_challenge_method"), "S256");
    assert!(!param(world, "code_challenge").is_empty());
    assert_eq!(param(world, "nonce").len(), 43);
    assert!(!param(world, "scope").contains("youtube"));
    let redirect = reqwest::Url::parse(&param(world, "redirect_uri")).unwrap();
    assert_eq!(redirect.scheme(), "http");
    assert_eq!(redirect.host_str(), Some("127.0.0.1"));
    assert_eq!(redirect.path(), "/oauth/callback");
    assert!(redirect.port().is_some());
}

#[then("the authorization request includes read-only YouTube access")]
fn youtube_scope(world: &mut Desktop) {
    assert!(
        param(world, "scope")
            .split(' ')
            .any(|scope| scope == "https://www.googleapis.com/auth/youtube.readonly")
    );
}

fn send(redirect: &reqwest::Url, query: &str) -> String {
    let mut stream = TcpStream::connect(("127.0.0.1", redirect.port().unwrap())).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    write!(
        stream,
        "GET {}?{} HTTP/1.1\r\nHost: localhost\r\n\r\n",
        redirect.path(),
        query
    )
    .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    response
}

fn callback(world: &mut Desktop, invalid_first: bool, denied: bool) {
    let state = param(world, "state");
    let redirect = reqwest::Url::parse(&param(world, "redirect_uri")).unwrap();
    let attempt = world.attempt.take().unwrap();
    let waiter = thread::spawn(move || attempt.wait(Duration::from_secs(3)));
    if invalid_first {
        let response = send(&redirect, "state=unrelated&code=wrong");
        assert!(response.starts_with("HTTP/1.1 400"));
    }
    let query = if denied {
        format!("state={state}&error=access_denied")
    } else {
        format!("state={state}&code=test-authorization-code")
    };
    let response = send(&redirect, &query);
    assert!(response.starts_with("HTTP/1.1 200"));
    assert!(!response.contains("test-authorization-code"));
    world.result = Some(waiter.join().unwrap());
}

#[when("the browser returns the matching authorization response")]
fn matching(world: &mut Desktop) {
    callback(world, false, false);
}

#[when("an unrelated callback arrives before the matching response")]
fn unrelated(world: &mut Desktop) {
    callback(world, true, false);
}

#[when("the browser returns a denial")]
fn denial(world: &mut Desktop) {
    callback(world, false, true);
}

#[then("ErAudio receives the authorization code")]
fn code(world: &mut Desktop) {
    assert_eq!(
        world.result.as_ref().unwrap().as_ref().unwrap().code,
        "test-authorization-code"
    );
}

#[then("ErAudio reports that sign-in was not completed")]
fn denied(world: &mut Desktop) {
    match world.result.as_ref().unwrap() {
        Err(error) => assert!(error.contains("canceled or denied")),
        Ok(_) => panic!("Sign-in unexpectedly succeeded"),
    }
}

#[tokio::main]
async fn main() {
    Desktop::run("tests/features/auth.feature").await;
}
