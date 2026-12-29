//! Supervises one adapter worker process (one device session).
//!
//! Trust model: the worker and everything it prints are untrusted. The
//! supervisor spawns it without a shell and with a scrubbed environment, drains
//! stderr into a bounded buffer, enforces per-method line limits, request-id
//! matching, unknown-field rejection, timeouts and cancellation, re-hashes image
//! bytes itself, re-validates decoded profiles, and clamps capabilities so that
//! write/firmware/transmit can never be reported as enabled. Any violation kills
//! the worker ("poisoned"); nothing is retried automatically.
//!
//! Phase 0: no Tauri command constructs a Worker. This code is exercised only by
//! tests against the simulator (adapters/sim/sim_worker.py).

use super::protocol::*;
use base64::Engine as _;
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Notify;
use tokio::time::Instant;

#[derive(Debug, Clone)]
pub struct WorkerSpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    /// Extra environment variables; the parent environment is NOT inherited.
    pub env: Vec<(String, String)>,
}

#[derive(Debug, Clone)]
pub struct Limits {
    pub hello_timeout: Duration,
    pub call_timeout: Duration,
    /// Codec calls that run an upstream tool several times (contract v3 decode, encode_profile, export).
    pub codec_timeout: Duration,
    /// Inactivity timeout for reads: the deadline is extended by every progress event,
    /// because live-mode radios legitimately take minutes (≈0.1 s per memory).
    pub read_timeout: Duration,
    /// Absolute cap on a read, however much progress it reports.
    pub read_hard_cap: Duration,
    pub cancel_grace: Duration,
    pub line_bytes: usize,
    pub image_line_bytes: usize,
    pub max_events: usize,
    pub stderr_tail_bytes: usize,
    pub max_image_bytes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            hello_timeout: Duration::from_secs(5), call_timeout: Duration::from_secs(10), codec_timeout: Duration::from_secs(60), read_timeout: Duration::from_secs(60), read_hard_cap: Duration::from_secs(30 * 60),
            cancel_grace: Duration::from_millis(750), line_bytes: 256 * 1024, image_line_bytes: 32 * 1024 * 1024,
            max_events: 100_000, stderr_tail_bytes: 64 * 1024, max_image_bytes: 16 * 1024 * 1024,
        }
    }
}

/// Cooperative cancellation handle shared between the UI command and the call.
#[derive(Clone, Default)]
pub struct CancelToken { flag: Arc<AtomicBool>, notify: Arc<Notify> }
impl CancelToken {
    pub fn new() -> Self { Self::default() }
    pub fn cancel(&self) { self.flag.store(true, Ordering::SeqCst); self.notify.notify_waiters(); }
    pub fn is_cancelled(&self) -> bool { self.flag.load(Ordering::SeqCst) }
    pub(crate) async fn cancelled(&self) {
        loop {
            let notified = self.notify.notified();
            if self.is_cancelled() { return; }
            notified.await;
        }
    }
}

enum Line { Complete(Vec<u8>), Eof, TooLarge }

pub struct Worker {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    partial: Vec<u8>,
    stderr_tail: Arc<Mutex<Vec<u8>>>,
    next_id: u64,
    poisoned: bool,
    limits: Limits,
    /// Contract version negotiated at hello (1, 2 or 3).
    contract: u32,
    pub hello: HelloResult,
}

const ENV_PASSTHROUGH: &[&str] = &["PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR"];

impl Worker {
    pub async fn spawn(spec: &WorkerSpec, limits: Limits) -> Result<Worker, AdapterError> {
        let mut cmd = Command::new(&spec.program);
        cmd.args(&spec.args).env_clear().stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        for key in ENV_PASSTHROUGH { if let Ok(v) = std::env::var(key) { cmd.env(key, v); } }
        cmd.env("PYTHONDONTWRITEBYTECODE", "1").env("PYTHONIOENCODING", "utf-8");
        for (k, v) in &spec.env { cmd.env(k, v); }
        let mut child = cmd.spawn().map_err(|e| AdapterError::new(ErrorCode::NotInstalled, format!("could not start adapter worker: {}", e.kind())))?;
        let stdin = child.stdin.take().expect("piped stdin");
        let stdout = BufReader::new(child.stdout.take().expect("piped stdout"));
        let stderr = child.stderr.take().expect("piped stderr");
        let stderr_tail = Arc::new(Mutex::new(Vec::new()));
        let tail = stderr_tail.clone();
        let cap = limits.stderr_tail_bytes;
        tokio::spawn(async move {
            // Always drain stderr so a chatty worker can never block on a full pipe.
            let mut stderr = stderr;
            let mut chunk = [0u8; 8192];
            while let Ok(n) = stderr.read(&mut chunk).await {
                if n == 0 { break; }
                let mut t = tail.lock().unwrap();
                t.extend_from_slice(&chunk[..n]);
                if t.len() > cap { let excess = t.len() - cap; t.drain(..excess); }
            }
        });
        let placeholder = HelloResult { contract_version: 0, adapter: AdapterInfo { id: String::new(), name: String::new(), version: String::new() }, upstream: UpstreamInfo { name: String::new(), version: None, license: String::new() }, methods: vec![], simulated: false };
        let mut worker = Worker { child, stdin, stdout, partial: Vec::new(), stderr_tail, next_id: 1, poisoned: false, limits, contract: 1, hello: placeholder };
        let timeout = worker.limits.hello_timeout;
        let raw = worker.call(Method::Hello, json!({}), timeout, &CancelToken::new(), &mut |_| {}).await?;
        let hello: HelloResult = worker.typed(raw)?;
        if !SUPPORTED_CONTRACTS.contains(&hello.contract_version) {
            worker.poison().await;
            return Err(AdapterError::new(ErrorCode::UnsupportedContract, format!("worker speaks contract v{}, Squawk supports v1–v{CONTRACT_VERSION}", hello.contract_version)));
        }
        let allowed: Vec<&str> = Method::ALL.iter().filter(|m| m.since() <= hello.contract_version).map(|m| m.as_str()).collect();
        if let Some(bad) = hello.methods.iter().find(|m| !allowed.contains(&m.as_str())) {
            worker.poison().await;
            return Err(AdapterError::new(ErrorCode::PolicyViolation, format!("worker advertises method {bad:?} outside contract v{}", hello.contract_version)));
        }
        worker.contract = hello.contract_version;
        worker.hello = hello;
        Ok(worker)
    }

    pub fn is_poisoned(&self) -> bool { self.poisoned }
    pub fn contract(&self) -> u32 { self.contract }

    /// Last bytes of worker stderr, lossily decoded, for opt-in diagnostics.
    pub fn stderr_tail(&self) -> String { String::from_utf8_lossy(&self.stderr_tail.lock().unwrap()).into_owned() }

    async fn poison(&mut self) {
        self.poisoned = true;
        let _ = self.child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(2), self.child.wait()).await;
    }

    async fn fail<T>(&mut self, err: AdapterError) -> Result<T, AdapterError> { self.poison().await; Err(err) }

    fn typed<T: DeserializeOwned>(&mut self, v: Value) -> Result<T, AdapterError> {
        serde_json::from_value(v).map_err(|e| { self.poisoned = true; let _ = self.child.start_kill(); AdapterError::new(ErrorCode::ProtocolError, format!("result does not match contract: {e}")) })
    }

    async fn read_line(&mut self, limit: usize) -> std::io::Result<Line> {
        read_line_bounded(&mut self.stdout, &mut self.partial, limit).await
    }

    async fn send(&mut self, id: &str, method: Method, params: &Value) -> Result<(), AdapterError> {
        let mut line = serde_json::to_vec(&WireRequest { v: ENVELOPE_VERSION, id, method, params }).expect("request serializes");
        line.push(b'\n');
        let io = async { self.stdin.write_all(&line).await?; self.stdin.flush().await };
        match tokio::time::timeout(Duration::from_secs(5), io).await {
            Ok(Ok(())) => Ok(()),
            _ => self.fail(AdapterError::new(ErrorCode::WorkerExited, "worker stopped accepting requests")).await,
        }
    }

    /// One request/response exchange with timeout and cancellation.
    pub async fn call(&mut self, method: Method, params: Value, timeout: Duration, cancel: &CancelToken, on_event: &mut (dyn FnMut(AdapterEvent) + Send)) -> Result<Value, AdapterError> {
        if self.poisoned { return Err(AdapterError::new(ErrorCode::WorkerExited, "worker was stopped after an earlier failure; start a new session")); }
        if method.since() > self.contract {
            return Err(AdapterError::new(ErrorCode::UnsupportedContract, format!("{} needs contract v{}; this worker speaks v{}", method.as_str(), method.since(), self.contract)));
        }
        let id = format!("r{}", self.next_id);
        self.next_id += 1;
        let limit = match method {
            Method::ReadImage | Method::Decode | Method::Encode | Method::EncodeProfile | Method::IdentifyImage | Method::ExportImage | Method::ListModels => self.limits.image_line_bytes,
            _ => self.limits.line_bytes,
        };
        self.send(&id, method, &params).await?;
        let started = Instant::now();
        let mut deadline = started + timeout;
        // Reads time out on inactivity: each progress event extends the deadline, up to a hard cap.
        let hard_cap = if method == Method::ReadImage { started + self.limits.read_hard_cap } else { deadline };
        let mut events = 0usize;
        let mut cancel_sent: Option<Instant> = None;
        loop {
            let wait_until = cancel_sent.map(|t| t + self.limits.cancel_grace).unwrap_or(deadline);
            let line = tokio::select! {
                line = self.read_line(limit) => line,
                _ = tokio::time::sleep_until(wait_until) => {
                    return if cancel_sent.is_some() {
                        self.fail(AdapterError::new(ErrorCode::Cancelled, "worker did not acknowledge cancellation and was stopped; nothing was written")).await
                    } else {
                        self.fail(AdapterError::new(ErrorCode::Timeout, format!("{} did not finish within {} ms; worker stopped", method.as_str(), timeout.as_millis()))).await
                    };
                }
                _ = cancel.cancelled(), if cancel_sent.is_none() => {
                    let cid = format!("c{}", self.next_id);
                    self.next_id += 1;
                    self.send(&cid, Method::Cancel, &json!({ "target": id })).await?;
                    cancel_sent = Some(Instant::now());
                    continue;
                }
            };
            let bytes = match line {
                Ok(Line::Complete(b)) => b,
                Ok(Line::TooLarge) => return self.fail(AdapterError::new(ErrorCode::MessageTooLarge, format!("worker message exceeded {limit} bytes"))).await,
                Ok(Line::Eof) | Err(_) => {
                    self.poisoned = true;
                    let status = tokio::time::timeout(Duration::from_secs(2), self.child.wait()).await.ok().and_then(Result::ok);
                    let code = status.and_then(|s| s.code()).map(|c| c.to_string()).unwrap_or_else(|| "unknown".into());
                    return Err(AdapterError::new(ErrorCode::WorkerExited, format!("worker exited (status {code}) before answering {}", method.as_str())));
                }
            };
            let msg: WireMessage = match serde_json::from_slice(&bytes) {
                Ok(m) => m,
                // Never echo worker output into errors: it may contain personal data.
                Err(e) => return self.fail(AdapterError::new(ErrorCode::ProtocolError, format!("malformed worker message ({:?} error at column {})", e.classify(), e.column()))).await,
            };
            if msg.v != ENVELOPE_VERSION { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "message has wrong protocol version")).await; }
            if msg.id != id { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "message answers a request that is not in flight")).await; }
            if let Some(kind) = msg.event {
                if msg.ok.is_some() || msg.result.is_some() || msg.error.is_some() { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "event mixed with response fields")).await; }
                events += 1;
                if events > self.limits.max_events { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "too many events")).await; }
                match parse_event(&kind, msg.data) {
                    Some(ev) => {
                        if method == Method::ReadImage && matches!(ev, AdapterEvent::Progress { .. }) {
                            deadline = (Instant::now() + timeout).min(hard_cap);
                        }
                        if cancel_sent.is_none() { on_event(ev); }
                    }
                    None => return self.fail(AdapterError::new(ErrorCode::ProtocolError, "malformed event")).await,
                }
                continue;
            }
            match (msg.ok, msg.result, msg.error, msg.data) {
                (Some(true), Some(result), None, None) => {
                    if cancel_sent.is_some() { return Err(AdapterError::new(ErrorCode::Cancelled, "cancelled; the late result was discarded")); }
                    if !result.is_object() { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "result must be an object")).await; }
                    return Ok(result);
                }
                (Some(false), None, Some(err), None) => {
                    let code = match serde_json::from_value::<ErrorCode>(Value::String(err.code.clone())) {
                        Ok(c) if c.worker_may_send() => c,
                        _ => return self.fail(AdapterError::new(ErrorCode::ProtocolError, "worker sent an error code it may not use")).await,
                    };
                    if cancel_sent.is_some() { return Err(AdapterError::new(ErrorCode::Cancelled, "cancelled; nothing was written")); }
                    return Err(AdapterError::new(code, err.message));
                }
                _ => return self.fail(AdapterError::new(ErrorCode::ProtocolError, "response must have ok=true+result or ok=false+error")).await,
            }
        }
    }

    /// Timeout for codec calls: contract v3 workers run an upstream tool (dmrconf) per call.
    fn codec_timeout(&self) -> Duration { if self.contract >= 3 { self.limits.codec_timeout } else { self.limits.call_timeout } }

    // ---- typed operations ------------------------------------------------------------
    pub async fn probe(&mut self) -> Result<ProbeResult, AdapterError> {
        let t = self.limits.call_timeout;
        let v = self.call(Method::Probe, json!({}), t, &CancelToken::new(), &mut |_| {}).await?;
        self.typed(v)
    }

    pub async fn capabilities(&mut self, model: &str) -> Result<Capabilities, AdapterError> {
        let t = self.limits.call_timeout;
        let v = self.call(Method::Capabilities, json!({ "model": model }), t, &CancelToken::new(), &mut |_| {}).await?;
        let w: WireCapabilities = self.typed(v)?;
        if w.write != "disabled" || w.firmware != "disabled" || w.transmit != "disabled" {
            return self.fail(AdapterError::new(ErrorCode::PolicyViolation, "worker claimed write, firmware or transmit capability; Squawk forbids these in contract v1")).await;
        }
        if [w.read, w.decode, w.encode, w.sdr_receive].contains(&SupportLevel::SquawkVerified) {
            return self.fail(AdapterError::new(ErrorCode::PolicyViolation, "workers may not self-assign squawk-verified; that requires recorded physical evidence")).await;
        }
        if w.model != model { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "capabilities answer a different model")).await; }
        Ok(Capabilities { model: w.model, image_size: w.image_size, read: w.read, decode: w.decode, encode: w.encode, sdr_receive: w.sdr_receive, write: "disabled", firmware: "disabled", transmit: "disabled", notes: w.notes, features: w.features })
    }

    pub async fn discover(&mut self) -> Result<Vec<Candidate>, AdapterError> {
        let t = self.limits.call_timeout;
        let v = self.call(Method::Discover, json!({}), t, &CancelToken::new(), &mut |_| {}).await?;
        Ok(self.typed::<DiscoverResult>(v)?.candidates)
    }

    /// Reads a complete image. `expected_size` comes from `capabilities` for the
    /// exact model; a different length is a PARTIAL_READ and nothing is returned.
    pub async fn read_image(&mut self, port: &str, expected_model: &str, expected_size: Option<u64>, cancel: &CancelToken, on_event: &mut (dyn FnMut(AdapterEvent) + Send)) -> Result<ImageRead, AdapterError> {
        self.read_image_with(port, expected_model, expected_size, false, cancel, on_event).await
    }

    /// `allow_model_mismatch`: the user deliberately chose to read even though the radio's
    /// memory looks like another model (contract v4 workers refuse otherwise).
    pub async fn read_image_with(&mut self, port: &str, expected_model: &str, expected_size: Option<u64>, allow_model_mismatch: bool, cancel: &CancelToken, on_event: &mut (dyn FnMut(AdapterEvent) + Send)) -> Result<ImageRead, AdapterError> {
        let t = self.limits.read_timeout;
        let params = if allow_model_mismatch { json!({ "port": port, "expectedModel": expected_model, "allowModelMismatch": true }) } else { json!({ "port": port, "expectedModel": expected_model }) };
        let v = self.call(Method::ReadImage, params, t, cancel, on_event).await?;
        let w: WireReadImage = self.typed(v)?;
        let image = match base64::engine::general_purpose::STANDARD.decode(w.image_b64.as_bytes()) {
            Ok(b) => b,
            Err(_) => return self.fail(AdapterError::new(ErrorCode::ProtocolError, "image is not valid base64")).await,
        };
        if image.is_empty() || image.len() > self.limits.max_image_bytes { return self.fail(AdapterError::new(ErrorCode::PartialRead, "image is empty or exceeds the maximum size")).await; }
        if image.len() as u64 != w.size { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "declared size does not match bytes")).await; }
        let sha = crate::util::sha256_hex(&image);
        if !w.sha256.eq_ignore_ascii_case(&sha) {
            return Err(AdapterError::new(ErrorCode::ChecksumMismatch, "image bytes do not match the worker's SHA-256; discarded").with_details(json!({ "computed": sha })));
        }
        if w.identity.model != expected_model {
            return Err(AdapterError::new(ErrorCode::WrongModel, format!("expected {expected_model}, device reports {}", w.identity.model)).with_details(json!({ "reported": w.identity })));
        }
        if let Some(n) = expected_size {
            if n != image.len() as u64 {
                return Err(AdapterError::new(ErrorCode::PartialRead, format!("{expected_model} images are {n} bytes; received {}", image.len())));
            }
        }
        Ok(ImageRead { identity: w.identity, image, sha256: sha })
    }

    /// Contract v4: uploads `image` to the radio on `port`. Called only by the core's
    /// approval-controlled execute path (policy allowlist, human approval, fresh read that
    /// matches the plan's original backup). Never retried.
    pub async fn write_image(&mut self, port: &str, model: &str, image: &[u8], cancel: &CancelToken, on_event: &mut (dyn FnMut(AdapterEvent) + Send)) -> Result<(), AdapterError> {
        if self.contract < Method::WriteImage.since() { return Err(AdapterError::new(ErrorCode::Unsupported, "this worker cannot write (contract v4 required)")); }
        let t = self.limits.read_timeout;
        let b64 = base64::engine::general_purpose::STANDARD.encode(image);
        let v = self.call(Method::WriteImage, json!({ "port": port, "expectedModel": model, "imageB64": b64, "expectedSha256": crate::util::sha256_hex(image) }), t, cancel, on_event).await?;
        let w: WireWrite = self.typed(v)?;
        if w.written as usize != image.len() { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "worker reports a different number of bytes written")).await; }
        Ok(())
    }

    pub async fn decode(&mut self, model: &str, image: &[u8]) -> Result<Decoded, AdapterError> {
        let t = self.codec_timeout();
        let b64 = base64::engine::general_purpose::STANDARD.encode(image);
        let v = self.call(Method::Decode, json!({ "model": model, "imageB64": b64 }), t, &CancelToken::new(), &mut |_| {}).await?;
        let w: WireDecode = self.typed(v)?;
        if !w.opaque.is_object() { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "opaque must be an object")).await; }
        if !memories_well_formed(&w.memories, self.contract) { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "memories must be objects with unique identities for this contract")).await; }
        let profile = crate::profile::parse_profile_value(w.profile)
            .map_err(|e| AdapterError::new(ErrorCode::InvalidProfile, format!("decoded profile rejected: {e}")))?;
        let issues = crate::profile::validate_profile(&profile);
        if crate::profile::has_errors(&issues) {
            let codes: Vec<&str> = issues.iter().filter(|i| i.level == crate::profile::Level::Error).map(|i| i.code).collect();
            return Err(AdapterError::new(ErrorCode::InvalidProfile, "decoded profile failed validation; not imported").with_details(json!({ "codes": codes })));
        }
        Ok(Decoded { profile, opaque: w.opaque, memories: w.memories, unmapped: w.unmapped, model_conflict: w.model_conflict })
    }

    // ---- contract v2 -----------------------------------------------------------------------
    pub async fn list_models(&mut self) -> Result<Vec<ModelInfo>, AdapterError> {
        let t = self.limits.call_timeout;
        let v = self.call(Method::ListModels, json!({}), t, &CancelToken::new(), &mut |_| {}).await?;
        Ok(self.typed::<WireListModels>(v)?.models)
    }

    /// Model detection is a hint only; the user must confirm the model.
    pub async fn identify_image(&mut self, image: &[u8]) -> Result<ImageIdentity, AdapterError> {
        let t = self.codec_timeout();
        let b64 = base64::engine::general_purpose::STANDARD.encode(image);
        let v = self.call(Method::IdentifyImage, json!({ "imageB64": b64 }), t, &CancelToken::new(), &mut |_| {}).await?;
        let id: ImageIdentity = self.typed(v)?;
        if !id.metadata.is_object() { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "metadata must be an object")).await; }
        Ok(id)
    }

    /// Builds an in-memory candidate image. The supervisor re-hashes the bytes; the
    /// caller must still decode the candidate independently before trusting it.
    pub async fn encode(&mut self, model: &str, base: &[u8], set: &[crate::profile::Channel], erase: &[i64]) -> Result<Encoded, AdapterError> {
        let t = self.limits.call_timeout;
        let b64 = base64::engine::general_purpose::STANDARD.encode(base);
        let v = self.call(Method::Encode, json!({ "model": model, "imageB64": b64, "set": set, "erase": erase }), t, &CancelToken::new(), &mut |_| {}).await?;
        self.encoded(v).await
    }

    /// Contract v3: losslessly merges a whole profile into the base codeplug, in memory.
    /// Same verification as `encode`; the caller must still decode the candidate itself.
    pub async fn encode_profile(&mut self, model: &str, base: &[u8], profile: &crate::profile::RadioProfile) -> Result<Encoded, AdapterError> {
        let t = self.codec_timeout();
        let b64 = base64::engine::general_purpose::STANDARD.encode(base);
        let v = self.call(Method::EncodeProfile, json!({ "model": model, "imageB64": b64, "profile": profile }), t, &CancelToken::new(), &mut |_| {}).await?;
        self.encoded(v).await
    }

    async fn encoded(&mut self, v: Value) -> Result<Encoded, AdapterError> {
        let w: WireEncode = self.typed(v)?;
        let image = match base64::engine::general_purpose::STANDARD.decode(w.image_b64.as_bytes()) {
            Ok(b) if !b.is_empty() && b.len() <= self.limits.max_image_bytes => b,
            _ => return self.fail(AdapterError::new(ErrorCode::ProtocolError, "candidate image is not valid base64 or has an invalid size")).await,
        };
        if image.len() as u64 != w.size { return self.fail(AdapterError::new(ErrorCode::ProtocolError, "declared size does not match bytes")).await; }
        let sha = crate::util::sha256_hex(&image);
        if !w.sha256.eq_ignore_ascii_case(&sha) { return Err(AdapterError::new(ErrorCode::ChecksumMismatch, "candidate bytes do not match the worker's SHA-256; discarded")); }
        if !memories_well_formed(&w.memories, self.contract) || w.messages.iter().any(|m| !matches!(m.level.as_str(), "error" | "warning") || m.text.chars().count() > 500) {
            return self.fail(AdapterError::new(ErrorCode::ProtocolError, "encode memories/messages are malformed")).await;
        }
        Ok(Encoded { image, sha256: sha, memories: w.memories, messages: w.messages })
    }

    /// Produces an upstream-loadable file of an image for manual recovery with upstream tools.
    pub async fn export_image(&mut self, model: &str, image: &[u8]) -> Result<(Vec<u8>, String), AdapterError> {
        let t = self.codec_timeout();
        let b64 = base64::engine::general_purpose::STANDARD.encode(image);
        let v = self.call(Method::ExportImage, json!({ "model": model, "imageB64": b64 }), t, &CancelToken::new(), &mut |_| {}).await?;
        let w: WireExport = self.typed(v)?;
        let ok_name = !w.file_name.is_empty() && w.file_name.len() <= 120 && w.file_name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')) && !w.file_name.starts_with('.');
        let bytes = match base64::engine::general_purpose::STANDARD.decode(w.image_b64.as_bytes()) {
            Ok(b) if ok_name && !b.is_empty() && b.len() <= self.limits.max_image_bytes => b,
            _ => return self.fail(AdapterError::new(ErrorCode::ProtocolError, "export result is malformed")).await,
        };
        Ok((bytes, w.file_name))
    }

    /// Graceful shutdown: close stdin and wait briefly, then kill.
    pub async fn shutdown(mut self) {
        let _ = self.stdin.shutdown().await;
        if tokio::time::timeout(Duration::from_secs(2), self.child.wait()).await.is_err() { let _ = self.child.kill().await; }
    }
}

/// Contracts v1/v2: device memories with a unique integer `number`.
/// Contract v3: entity views `{key, kind, id, data}` (exactly those fields) with a unique `key`.
/// Memory views: integer `number` identities (contracts v1/v2), string-`key` entity views
/// (contract v3, codeplugs), and either form in contract v4. One list never mixes forms,
/// and identities are unique.
pub(crate) fn memories_well_formed(memories: &[Value], contract: u32) -> bool {
    let numbered = || {
        let mut seen = std::collections::HashSet::new();
        memories.iter().all(|m| m.as_object().and_then(|o| o.get("number")).and_then(Value::as_i64).is_some_and(|n| seen.insert(n)))
    };
    let entities = || {
        let mut seen = std::collections::HashSet::new();
        memories.iter().all(|m| {
            let Some(o) = m.as_object() else { return false };
            let short = |k: &str, max: usize| o.get(k).and_then(Value::as_str).is_some_and(|s| s.chars().count() <= max);
            o.len() == 4 && o.contains_key("data") && short("kind", 60) && short("id", 200)
                && o.get("key").and_then(Value::as_str).is_some_and(|k| !k.is_empty() && k.chars().count() <= 200 && seen.insert(k.to_string()))
        })
    };
    match contract { 3 => entities(), 4 => numbered() || entities(), _ => numbered() }
}

fn parse_event(kind: &str, data: Option<Value>) -> Option<AdapterEvent> {
    let data = data?;
    let obj = data.as_object()?;
    match kind {
        "progress" => {
            if obj.keys().any(|k| !matches!(k.as_str(), "done" | "total" | "stage")) { return None; }
            let done = obj.get("done")?.as_u64()?;
            let total = obj.get("total")?.as_u64()?;
            let stage = obj.get("stage").and_then(Value::as_str).unwrap_or("").chars().take(60).collect();
            (total > 0 && done <= total && total <= 10_000_000).then_some(AdapterEvent::Progress { done, total, stage })
        }
        "log" => {
            if obj.keys().any(|k| !matches!(k.as_str(), "level" | "message")) { return None; }
            let level = obj.get("level")?.as_str()?;
            if !matches!(level, "debug" | "info" | "warn" | "error") { return None; }
            Some(AdapterEvent::Log { level: level.into(), message: obj.get("message")?.as_str()?.chars().take(500).collect() })
        }
        _ => None,
    }
}

/// Reads one '\n'-terminated line without ever buffering more than `limit` bytes.
/// Cancellation-safe: partial data is kept in `partial` across calls.
async fn read_line_bounded<R: AsyncBufRead + Unpin>(r: &mut R, partial: &mut Vec<u8>, limit: usize) -> std::io::Result<Line> {
    loop {
        let available = r.fill_buf().await?;
        if available.is_empty() { return Ok(Line::Eof); }
        if let Some(pos) = available.iter().position(|b| *b == b'\n') {
            if partial.len() + pos > limit { return Ok(Line::TooLarge); }
            partial.extend_from_slice(&available[..pos]);
            r.consume(pos + 1);
            return Ok(Line::Complete(std::mem::take(partial)));
        }
        let n = available.len();
        if partial.len() + n > limit { return Ok(Line::TooLarge); }
        partial.extend_from_slice(available);
        r.consume(n);
    }
}
