use oauth2::basic::BasicClient;
use oauth2::{
    AuthUrl, ClientId, CsrfToken, PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, Scope,
};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::thread;
use std::time::{Duration, Instant};

const CLIENT_ID: &str = "496741257133-4o5mkhsej6sl6il2fri5tpu9hdc0h68i.apps.googleusercontent.com";
const CALLBACK_PATH: &str = "/oauth/callback";
const MAX_REQUEST_BYTES: usize = 8192;

pub struct Authorization {
    pub code: String,
    pub verifier: PkceCodeVerifier,
    pub nonce: CsrfToken,
    pub redirect_uri: String,
}

pub struct AuthorizationAttempt {
    listener: TcpListener,
    state: CsrfToken,
    verifier: PkceCodeVerifier,
    nonce: CsrfToken,
    redirect_uri: String,
    url: String,
}

impl AuthorizationAttempt {
    pub fn new(youtube: bool) -> Result<Self, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|error| format!("Could not start the sign-in callback: {error}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|error| format!("Could not configure the sign-in callback: {error}"))?;
        let redirect_uri = format!(
            "http://127.0.0.1:{}{CALLBACK_PATH}",
            listener
                .local_addr()
                .map_err(|error| error.to_string())?
                .port()
        );
        let client = BasicClient::new(ClientId::new(CLIENT_ID.to_string()))
            .set_auth_uri(
                AuthUrl::new("https://accounts.google.com/o/oauth2/v2/auth".to_string())
                    .map_err(|error| error.to_string())?,
            )
            .set_redirect_uri(
                RedirectUrl::new(redirect_uri.clone()).map_err(|error| error.to_string())?,
            );
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        let nonce = CsrfToken::new_random_len(32);
        let mut request = client
            .authorize_url(CsrfToken::new_random)
            .add_scope(Scope::new("openid".into()))
            .add_scope(Scope::new("email".into()))
            .set_pkce_challenge(challenge)
            .add_extra_param("nonce", nonce.secret())
            .add_extra_param("access_type", "offline")
            .add_extra_param("prompt", "consent");
        if youtube {
            request = request.add_scope(Scope::new(
                "https://www.googleapis.com/auth/youtube.readonly".into(),
            ));
        }
        let (url, state) = request.url();
        Ok(Self {
            listener,
            state,
            verifier,
            nonce,
            redirect_uri,
            url: url.into(),
        })
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    pub fn wait(self, timeout: Duration) -> Result<Authorization, String> {
        let deadline = Instant::now() + timeout;
        loop {
            if Instant::now() >= deadline {
                return Err("Google sign-in timed out. Try again.".into());
            }
            match self.listener.accept() {
                Ok((mut stream, _)) => {
                    if let Some(result) = self.handle_connection(&mut stream) {
                        let code = result?;
                        return Ok(Authorization {
                            code,
                            verifier: self.verifier,
                            nonce: self.nonce,
                            redirect_uri: self.redirect_uri,
                        });
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(error) => return Err(format!("The sign-in callback failed: {error}")),
            }
        }
    }

    fn handle_connection(&self, stream: &mut TcpStream) -> Option<Result<String, String>> {
        let result = read_callback(stream, &self.state);
        let (status, message) = match &result {
            Some(Ok(_)) => ("200 OK", "Return to ErAudio to finish signing in."),
            Some(Err(_)) => ("200 OK", "Sign-in was not completed. Return to ErAudio."),
            None => (
                "400 Bad Request",
                "This sign-in request could not be accepted.",
            ),
        };
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\n\
             Cache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{message}",
            message.len()
        );
        if let Err(error) = stream.write_all(response.as_bytes()) {
            eprintln!("Could not send the sign-in callback response: {error}");
        }
        result
    }
}

fn read_callback(
    stream: &mut TcpStream,
    expected_state: &CsrfToken,
) -> Option<Result<String, String>> {
    stream.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    let mut buffer = [0; MAX_REQUEST_BYTES];
    let mut length = 0;
    while length < buffer.len() && !buffer[..length].windows(4).any(|part| part == b"\r\n\r\n") {
        let read = stream.read(&mut buffer[length..]).ok()?;
        if read == 0 {
            return None;
        }
        length += read;
    }
    if !buffer[..length].windows(4).any(|part| part == b"\r\n\r\n") {
        return None;
    }
    let first_line = std::str::from_utf8(&buffer[..length])
        .ok()?
        .lines()
        .next()?;
    let mut parts = first_line.split(' ');
    if parts.next()? != "GET" {
        return None;
    }
    let target = parts.next()?;
    if !target.starts_with('/')
        || target.starts_with("//")
        || parts.next()? != "HTTP/1.1"
        || parts.next().is_some()
    {
        return None;
    }
    let url = reqwest::Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    if url.path() != CALLBACK_PATH || url.fragment().is_some() {
        return None;
    }
    let mut state = None;
    let mut code = None;
    let mut error = None;
    for (name, value) in url.query_pairs() {
        let slot = match name.as_ref() {
            "state" => &mut state,
            "code" => &mut code,
            "error" => &mut error,
            _ => continue,
        };
        if slot.replace(value.into_owned()).is_some() {
            return None;
        }
    }
    if CsrfToken::new(state?) != *expected_state || (code.is_some() && error.is_some()) {
        return None;
    }
    if error.is_some() {
        return Some(Err("Google sign-in was canceled or denied.".into()));
    }
    let code = code?;
    if code.is_empty() || code.len() > 4096 {
        return None;
    }
    Some(Ok(code))
}
