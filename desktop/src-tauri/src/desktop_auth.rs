use crate::auth::{Authorization, AuthorizationAttempt};
use crate::credentials;
use crate::updates::ensure_tls_provider;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::Duration;
use tauri::async_runtime::Mutex as AsyncMutex;
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::{HSTRING, PCWSTR};

const MAX_REPLY_BYTES: usize = 32768;
const ORIGIN: &str = "https://tauri.localhost";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Credentials {
    credential: String,
    access_token: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrokerReply {
    credential: String,
    #[serde(deserialize_with = "present_optional_string")]
    access_token: Option<String>,
    #[serde(deserialize_with = "present_optional_string")]
    refresh_token: Option<String>,
}

fn present_optional_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::deserialize(deserializer)
}

struct StoredToken {
    token: String,
    remember: bool,
}

#[derive(Default)]
struct Tokens {
    active: Option<StoredToken>,
    pending: Option<StoredToken>,
}

#[derive(Default)]
pub struct DesktopAuth {
    gate: AsyncMutex<()>,
    tokens: Mutex<Tokens>,
}

impl DesktopAuth {
    pub async fn sign_in(&self, youtube: bool, remember: bool) -> Result<Credentials, String> {
        let _guard = self.gate.lock().await;
        self.tokens
            .lock()
            .map_err(|error| error.to_string())?
            .pending = None;
        let attempt = AuthorizationAttempt::new(youtube)?;
        open_browser(attempt.url())
            .map_err(|error| format!("{error} Google sign-in could not continue."))?;
        let authorization =
            tauri::async_runtime::spawn_blocking(move || attempt.wait(Duration::from_secs(300)))
                .await
                .map_err(|error| format!("Could not finish Google sign-in: {error}"))??;
        let reply = exchange(authorization).await?;
        let token = reply
            .refresh_token
            .ok_or("Google did not provide a reconnect credential. Try signing in again.")?;
        self.tokens
            .lock()
            .map_err(|error| error.to_string())?
            .pending = Some(StoredToken { token, remember });
        Ok(Credentials {
            credential: reply.credential,
            access_token: reply.access_token,
        })
    }

    pub async fn commit(&self) -> Result<(), String> {
        let _guard = self.gate.lock().await;
        let mut tokens = self.tokens.lock().map_err(|error| error.to_string())?;
        let pending = tokens
            .pending
            .as_ref()
            .ok_or("There is no Google sign-in to save.")?;
        if pending.remember {
            credentials::write(&pending.token)?;
        } else {
            credentials::delete()?;
        }
        tokens.active = tokens.pending.take();
        Ok(())
    }

    pub async fn refresh(&self) -> Result<Option<Credentials>, String> {
        let _guard = self.gate.lock().await;
        let (token, remember) = {
            let tokens = self.tokens.lock().map_err(|error| error.to_string())?;
            if let Some(active) = &tokens.active {
                (Some(active.token.clone()), active.remember)
            } else {
                (credentials::read()?, true)
            }
        };
        let Some(token) = token else { return Ok(None) };
        let mut reply = broker(
            "/desktop-google-refresh",
            serde_json::json!({ "refreshToken": token }),
        )
        .await?;
        let next = if let Some(next) = reply.refresh_token.take() {
            if remember && next != token {
                credentials::write(&next)?;
            }
            next
        } else {
            token
        };
        self.tokens
            .lock()
            .map_err(|error| error.to_string())?
            .active = Some(StoredToken {
            token: next,
            remember,
        });
        Ok(Some(Credentials {
            credential: reply.credential,
            access_token: reply.access_token,
        }))
    }

    pub async fn sign_out(&self) -> Result<(), String> {
        let _guard = self.gate.lock().await;
        *self.tokens.lock().map_err(|error| error.to_string())? = Tokens::default();
        credentials::delete()
    }
}

pub fn open_browser(url: &str) -> Result<(), String> {
    let url = HSTRING::from(url);
    let result = unsafe {
        ShellExecuteW(
            None,
            windows::core::w!("open"),
            &url,
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err("Could not open the system browser.".into());
    }
    Ok(())
}

async fn exchange(authorization: Authorization) -> Result<BrokerReply, String> {
    broker(
        "/desktop-google-code",
        serde_json::json!({
            "code": authorization.code,
            "verifier": authorization.verifier.secret(),
            "nonce": authorization.nonce.secret(),
            "redirectUri": authorization.redirect_uri,
        }),
    )
    .await
}

async fn broker(path: &str, body: serde_json::Value) -> Result<BrokerReply, String> {
    let config: serde_json::Value = serde_json::from_str(include_str!("../../../ErAudio.json"))
        .map_err(|_| "The desktop history configuration is invalid.")?;
    let endpoint = config["historySync"]["endpoint"]
        .as_str()
        .ok_or("The desktop history service is not configured.")?;
    let mut url =
        reqwest::Url::parse(endpoint).map_err(|_| "The desktop history service URL is invalid.")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("The desktop history service URL is invalid.".into());
    }
    url.set_path(path);
    ensure_tls_provider()?;
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| format!("Could not start Google sign-in: {}", error.without_url()))?;
    request_broker(&client, url, body).await
}

async fn request_broker(
    client: &reqwest::Client,
    url: reqwest::Url,
    body: serde_json::Value,
) -> Result<BrokerReply, String> {
    let mut response = client
        .post(url)
        .header("Origin", ORIGIN)
        .header("X-Requested-With", "XmlHttpRequest")
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|error| {
            format!(
                "Could not contact the Google sign-in service: {}",
                error.without_url()
            )
        })?;
    if !response.status().is_success() {
        return Err(format!(
            "Google sign-in service failed (HTTP {}).",
            response.status().as_u16()
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| {
        format!(
            "Could not read the Google sign-in response: {}",
            error.without_url()
        )
    })? {
        if chunk.len() > MAX_REPLY_BYTES - bytes.len() {
            return Err("The Google sign-in response is too large.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let reply: BrokerReply = serde_json::from_slice(&bytes)
        .map_err(|_| "The Google sign-in service returned an invalid response.")?;
    if reply.credential.is_empty()
        || reply.access_token.as_ref().is_some_and(String::is_empty)
        || reply.refresh_token.as_ref().is_some_and(String::is_empty)
    {
        return Err("The Google sign-in service returned an invalid response.".into());
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    async fn request(status: &str, body: String) -> Result<BrokerReply, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let url = reqwest::Url::parse(&format!(
            "http://{}/desktop-google-code",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let status = status.to_string();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut request = Vec::new();
            let mut buffer = [0; 1024];
            while !request.windows(4).any(|part| part == b"\r\n\r\n") {
                let read = stream.read(&mut buffer).unwrap();
                assert!(read > 0);
                request.extend_from_slice(&buffer[..read]);
            }
            let headers = String::from_utf8_lossy(&request).to_lowercase();
            assert!(headers.contains("origin: https://tauri.localhost"));
            assert!(headers.contains("x-requested-with: xmlhttprequest"));
            let header_end = request
                .windows(4)
                .position(|part| part == b"\r\n\r\n")
                .unwrap()
                + 4;
            let content_length: usize = headers
                .lines()
                .find_map(|line| line.strip_prefix("content-length: "))
                .unwrap()
                .trim()
                .parse()
                .unwrap();
            while request.len() < header_end + content_length {
                let read = stream.read(&mut buffer).unwrap();
                assert!(read > 0);
                request.extend_from_slice(&buffer[..read]);
            }
            write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        });
        ensure_tls_provider().unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let result = request_broker(&client, url, serde_json::json!({ "code": "test-code" })).await;
        server.join().unwrap();
        result
    }

    #[tokio::test]
    async fn broker_response_is_bounded_and_requires_complete_credentials() {
        let reply = request(
            "200 OK",
            r#"{"credential":"test-id","accessToken":null,"refreshToken":"test-refresh"}"#.into(),
        )
        .await
        .unwrap();
        assert_eq!(reply.credential, "test-id");
        assert_eq!(reply.refresh_token.as_deref(), Some("test-refresh"));
        let missing = request(
            "200 OK",
            r#"{"credential":"test-id","refreshToken":null}"#.into(),
        )
        .await;
        assert!(matches!(missing, Err(error) if error.contains("invalid response")));
        let rejected = request("401 Unauthorized", "{}".into()).await;
        assert!(matches!(rejected, Err(error) if error.contains("HTTP 401")));
        let oversized = request("200 OK", "x".repeat(MAX_REPLY_BYTES + 1)).await;
        assert!(matches!(oversized, Err(error) if error.contains("too large")));
    }
}
