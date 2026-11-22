//! Minimal HTTP/1.1 client for the local Ollama daemon (ADR-006).
//!
//! Local-only by construction: the client is configured with a **port**, never a host
//! or URL, and always connects to `127.0.0.1`. It does not resolve names, read proxy
//! settings or speak TLS, and request paths are compile-time constants. Responses are
//! size-capped, and every call has a connect timeout and an overall deadline.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

pub const DEFAULT_PORT: u16 = 11434;
/// Largest response body accepted from Ollama.
pub const MAX_BODY: usize = 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum OllamaError {
    #[error("Ollama is not running on this computer (127.0.0.1:{0})")]
    NotRunning(u16),
    #[error("Ollama did not answer in time")]
    Timeout,
    #[error("Ollama's answer was larger than {MAX_BODY} bytes")]
    TooLarge,
    #[error("Ollama returned HTTP {0}: {1}")]
    Http(u16, String),
    #[error("Ollama's answer could not be read: {0}")]
    Protocol(String),
}

/// One entry of `/api/tags`. Ollama adds fields over time, so unknown fields are ignored
/// here; every field Squawk relies on is checked explicitly.
#[derive(Debug, Clone, Deserialize)]
pub struct TagModel {
    pub name: String,
    #[serde(default)] pub digest: String,
    #[serde(default)] pub size: u64,
    #[serde(default)] pub details: TagDetails,
    #[serde(default)] pub capabilities: Vec<String>,
    #[serde(default)] pub remote_host: Option<String>,
    #[serde(default)] pub remote_model: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct TagDetails {
    #[serde(default)] pub family: String,
    #[serde(default)] pub parameter_size: String,
    #[serde(default)] pub quantization_level: String,
}

/// A model as Squawk presents it. `unavailable` explains why a model cannot be chosen.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModel {
    pub name: String,
    pub digest: String,
    pub family: String,
    pub parameter_size: String,
    pub quantization: String,
    pub size_bytes: u64,
    pub capabilities: Vec<String>,
    pub unavailable: Option<String>,
}

impl TagModel {
    /// Why this model may not be used, or None if it runs locally and can chat.
    pub fn unavailable_reason(&self) -> Option<&'static str> {
        let n = self.name.to_ascii_lowercase();
        if self.remote_host.is_some() || self.remote_model.is_some() || n.ends_with(":cloud") || n.ends_with("-cloud") || n.contains(":cloud-") {
            return Some("runs on a remote server; Squawk only uses models that run on this computer");
        }
        if !self.capabilities.is_empty() && !self.capabilities.iter().any(|c| c == "completion") {
            return Some("cannot chat (for example, an embedding model)");
        }
        None
    }

    pub fn to_local(&self) -> LocalModel {
        LocalModel {
            name: self.name.clone(), digest: self.digest.chars().take(12).collect(), family: self.details.family.clone(),
            parameter_size: self.details.parameter_size.clone(), quantization: self.details.quantization_level.clone(),
            size_bytes: self.size, capabilities: self.capabilities.clone(), unavailable: self.unavailable_reason().map(String::from),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Ollama { port: u16 }

impl Ollama {
    pub fn new(port: u16) -> Ollama { Ollama { port } }

    /// The port may be overridden with `SQUAWK_OLLAMA_PORT` (tests and unusual installs);
    /// the host is always 127.0.0.1.
    pub fn from_env() -> Ollama {
        let port = std::env::var("SQUAWK_OLLAMA_PORT").ok().and_then(|p| p.parse::<u16>().ok()).filter(|p| *p != 0).unwrap_or(DEFAULT_PORT);
        Ollama::new(port)
    }

    pub fn port(&self) -> u16 { self.port }

    fn addr(&self) -> SocketAddr { SocketAddr::from((Ipv4Addr::LOCALHOST, self.port)) }

    async fn request(&self, method: &'static str, path: &'static str, body: Option<&Value>, deadline: Duration) -> Result<Vec<u8>, OllamaError> {
        let fut = async {
            let mut stream = match tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(self.addr())).await {
                Ok(Ok(s)) => s,
                Ok(Err(_)) => return Err(OllamaError::NotRunning(self.port)),
                Err(_) => return Err(OllamaError::Timeout),
            };
            let payload = body.map(|b| serde_json::to_vec(b).expect("request serializes")).unwrap_or_default();
            let mut head = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUser-Agent: squawk\r\nAccept: application/json\r\nConnection: close\r\n", self.port);
            if body.is_some() { head.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", payload.len())); }
            head.push_str("\r\n");
            stream.write_all(head.as_bytes()).await.map_err(|e| OllamaError::Protocol(e.kind().to_string()))?;
            stream.write_all(&payload).await.map_err(|e| OllamaError::Protocol(e.kind().to_string()))?;
            let mut raw = Vec::new();
            let mut chunk = [0u8; 16 * 1024];
            loop {
                let n = stream.read(&mut chunk).await.map_err(|e| OllamaError::Protocol(e.kind().to_string()))?;
                if n == 0 { break; }
                raw.extend_from_slice(&chunk[..n]);
                if raw.len() > MAX_BODY + 16 * 1024 { return Err(OllamaError::TooLarge); }
            }
            parse_response(&raw)
        };
        tokio::time::timeout(deadline, fut).await.map_err(|_| OllamaError::Timeout)?
    }

    async fn json(&self, method: &'static str, path: &'static str, body: Option<&Value>, deadline: Duration) -> Result<Value, OllamaError> {
        let bytes = self.request(method, path, body, deadline).await?;
        serde_json::from_slice(&bytes).map_err(|e| OllamaError::Protocol(format!("not JSON ({:?})", e.classify())))
    }

    pub async fn version(&self) -> Result<String, OllamaError> {
        let v = self.json("GET", "/api/version", None, Duration::from_secs(5)).await?;
        v["version"].as_str().map(String::from).ok_or_else(|| OllamaError::Protocol("no version".into()))
    }

    pub async fn tags(&self) -> Result<Vec<TagModel>, OllamaError> {
        let v = self.json("GET", "/api/tags", None, Duration::from_secs(10)).await?;
        serde_json::from_value(v.get("models").cloned().unwrap_or(Value::Array(vec![]))).map_err(|e| OllamaError::Protocol(e.to_string()))
    }

    /// Model metadata, including its licence text.
    pub async fn show(&self, model: &str) -> Result<Value, OllamaError> {
        self.json("POST", "/api/show", Some(&serde_json::json!({ "model": model })), Duration::from_secs(20)).await
    }

    /// One non-streaming chat completion. Returns the assistant message content.
    pub async fn chat(&self, body: &Value, deadline: Duration) -> Result<String, OllamaError> {
        let v = self.json("POST", "/api/chat", Some(body), deadline).await?;
        if let Some(e) = v.get("error").and_then(Value::as_str) { return Err(OllamaError::Http(500, e.chars().take(200).collect())); }
        v["message"]["content"].as_str().map(String::from).ok_or_else(|| OllamaError::Protocol("no message content".into()))
    }
}

/// Parses an HTTP/1.1 response read to EOF: status, headers, then a plain or chunked body.
fn parse_response(raw: &[u8]) -> Result<Vec<u8>, OllamaError> {
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n").ok_or_else(|| OllamaError::Protocol("incomplete response".into()))?;
    let head = std::str::from_utf8(&raw[..split]).map_err(|_| OllamaError::Protocol("headers are not text".into()))?;
    let mut lines = head.split("\r\n");
    let status_line = lines.next().unwrap_or_default();
    let status: u16 = status_line.split_whitespace().nth(1).and_then(|s| s.parse().ok()).ok_or_else(|| OllamaError::Protocol("no status".into()))?;
    let mut chunked = false;
    let mut length: Option<usize> = None;
    for line in lines {
        let Some((k, v)) = line.split_once(':') else { continue };
        let (k, v) = (k.trim().to_ascii_lowercase(), v.trim());
        if k == "transfer-encoding" && v.eq_ignore_ascii_case("chunked") { chunked = true; }
        if k == "content-length" { length = v.parse().ok(); }
    }
    let rest = &raw[split + 4..];
    let body = if chunked { dechunk(rest)? } else {
        match length {
            Some(n) if n > MAX_BODY => return Err(OllamaError::TooLarge),
            Some(n) if rest.len() < n => return Err(OllamaError::Protocol("response ended early".into())),
            Some(n) => rest[..n].to_vec(),
            None => rest.to_vec(),
        }
    };
    if body.len() > MAX_BODY { return Err(OllamaError::TooLarge); }
    if !(200..300).contains(&status) {
        let msg = serde_json::from_slice::<Value>(&body).ok().and_then(|v| v["error"].as_str().map(String::from)).unwrap_or_default();
        return Err(OllamaError::Http(status, msg.chars().take(200).collect()));
    }
    Ok(body)
}

fn dechunk(mut data: &[u8]) -> Result<Vec<u8>, OllamaError> {
    let mut out = Vec::new();
    loop {
        let eol = data.windows(2).position(|w| w == b"\r\n").ok_or_else(|| OllamaError::Protocol("bad chunk".into()))?;
        let size_text = std::str::from_utf8(&data[..eol]).map_err(|_| OllamaError::Protocol("bad chunk".into()))?;
        let size = usize::from_str_radix(size_text.split(';').next().unwrap_or("").trim(), 16).map_err(|_| OllamaError::Protocol("bad chunk".into()))?;
        data = &data[eol + 2..];
        if size == 0 { return Ok(out); }
        if data.len() < size + 2 || out.len() + size > MAX_BODY { return Err(if out.len() + size > MAX_BODY { OllamaError::TooLarge } else { OllamaError::Protocol("chunk ended early".into()) }); }
        out.extend_from_slice(&data[..size]);
        data = &data[size + 2..];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn responses_parse_plain_chunked_and_errors() {
        assert_eq!(parse_response(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}").unwrap(), b"{}");
        assert_eq!(parse_response(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\n{\"a\r\n4\r\n\":1}\r\n0\r\n\r\n").unwrap(), b"{\"a\":1}");
        assert_eq!(parse_response(b"HTTP/1.1 404 Not Found\r\nContent-Length: 27\r\n\r\n{\"error\":\"model not found\"}"), Err(OllamaError::Http(404, "model not found".into())));
        assert!(matches!(parse_response(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n{}"), Err(OllamaError::Protocol(_))));
        assert_eq!(parse_response(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", MAX_BODY + 1).as_bytes()), Err(OllamaError::TooLarge));
    }

    #[test]
    fn remote_and_non_chat_models_are_not_selectable() {
        let m = |name: &str, remote: bool, caps: &[&str]| TagModel { name: name.into(), digest: "abc".into(), size: 1, details: TagDetails::default(),
            capabilities: caps.iter().map(|c| c.to_string()).collect(), remote_host: remote.then(|| "https://ollama.com:443".into()), remote_model: None };
        assert!(m("llama3.2:latest", false, &["completion", "tools"]).unavailable_reason().is_none());
        assert!(m("minimax-m2.5:cloud", false, &["completion"]).unavailable_reason().is_some());
        assert!(m("innocent-name", true, &["completion"]).unavailable_reason().is_some(), "remote_host alone is enough");
        assert!(m("nomic-embed-text", false, &["embedding"]).unavailable_reason().is_some());
    }

    #[tokio::test]
    async fn the_client_only_ever_connects_to_loopback() {
        // A port with nothing listening on 127.0.0.1 is "not running", never a lookup elsewhere.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        assert_eq!(Ollama::new(port).version().await, Err(OllamaError::NotRunning(port)));
        assert_eq!(Ollama::new(port).addr().ip(), std::net::IpAddr::V4(Ipv4Addr::LOCALHOST));
    }
}
