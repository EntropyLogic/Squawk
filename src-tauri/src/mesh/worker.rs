//! Supervises the Meshtastic worker (adapters/meshtastic/meshtastic_worker.py): one long-lived
//! process per node session, speaking mesh-protocol v1 (JSON lines; requests, responses and
//! pushed events).
//!
//! Trust model, as for the other adapters: the worker and everything it prints are untrusted.
//! It is spawned without a shell, with a scrubbed environment and a private HOME. Lines are
//! bounded, responses must match a pending request id, and events must parse into their typed
//! shapes (unknown fields rejected). Any violation kills the worker ("poisoned") and the
//! session ends; nothing is retried automatically.

use crate::store::mesh::{MeshChannel, MeshIdentity, MeshNode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{mpsc, oneshot};

pub const PROTOCOL: u64 = 1;
const MAX_LINE: usize = 64 * 1024;
const STDERR_TAIL: usize = 4096;

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum WorkerError {
    #[error("{message}")]
    Remote { code: String, message: String },
    #[error("the Meshtastic worker stopped ({0})")]
    Gone(String),
    #[error("the Meshtastic worker broke the protocol ({0}) and was stopped")]
    Poisoned(String),
    #[error("the Meshtastic worker did not answer in time")]
    Timeout,
    #[error("could not start the Meshtastic worker: {0}")]
    Spawn(String),
}

impl WorkerError {
    pub fn code(&self) -> &str {
        match self { WorkerError::Remote { code, .. } => code, WorkerError::Gone(_) => "WORKER_GONE", WorkerError::Poisoned(_) => "WORKER_POISONED",
            WorkerError::Timeout => "TIMEOUT", WorkerError::Spawn(_) => "NOT_INSTALLED" }
    }
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TextEvent {
    pub packet_id: Option<i64>,
    pub from: i64,
    pub to: i64,
    pub channel: i64,
    pub pki: bool,
    pub text: Option<String>,
    pub rx_time: Option<i64>,
    pub hops: Option<i64>,
    pub snr: Option<f64>,
    pub via_mqtt: bool,
    pub reply_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AckEvent {
    pub packet_id: Option<i64>,
    pub from: i64,
    pub to: i64,
    pub channel: i64,
    pub pki: bool,
    pub request_id: i64,
    pub error: String,
    pub implicit: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectionEvent { pub state: String, #[serde(default)] pub detail: Option<String> }

#[derive(Debug, Clone, PartialEq)]
pub enum WorkerEvent {
    Connection(ConnectionEvent),
    Text(TextEvent),
    Ack(AckEvent),
    Node(MeshNode),
    /// The process ended (or was killed); `reason` is for the user, without message text.
    Exited(String),
}

#[derive(Debug, Clone, PartialEq, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoraView {
    pub use_preset: Option<bool>,
    pub modem_preset: Option<String>,
    pub region: Option<String>,
    pub hop_limit: Option<i64>,
    pub tx_enabled: Option<bool>,
    pub channel_num: Option<i64>,
    /// A fixed frequency in MHz (0 = none).
    #[serde(default)]
    pub override_frequency: Option<f64>,
    /// What the node transmits on, by the firmware's formula; None where Squawk can't tell.
    #[serde(default)]
    pub slot: Option<i64>,
    #[serde(default)]
    pub frequency_mhz: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot { pub identity: MeshIdentity, pub channels: Vec<MeshChannel>, pub nodes: Vec<MeshNode>, pub lora: LoraView }

#[derive(Debug, Clone)]
pub struct Spec { pub python: PathBuf, pub script: PathBuf, pub extra_env: Vec<(String, String)> }

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, WorkerError>>>>>;

pub struct MeshWorker {
    child: Child,
    stdin: ChildStdin,
    pending: Pending,
    next: u64,
    poisoned: Arc<AtomicBool>,
    stderr: Arc<Mutex<Vec<u8>>>,
    home: PathBuf,
}

impl Drop for MeshWorker {
    fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.home); }
}

impl MeshWorker {
    pub async fn spawn(spec: &Spec, events: mpsc::UnboundedSender<WorkerEvent>) -> Result<MeshWorker, WorkerError> {
        let home = crate::service::session_home("meshtastic").map_err(|e| WorkerError::Spawn(e.to_string()))?;
        let mut cmd = Command::new(&spec.python);
        cmd.arg("-I").arg(&spec.script).env_clear().env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin").env("HOME", &home).env("TMPDIR", &home)
            .env("PYTHONIOENCODING", "utf-8").env("PYTHONDONTWRITEBYTECODE", "1").env("LANG", "C.UTF-8")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        for (k, v) in &spec.extra_env { cmd.env(k, v); }
        let mut child = cmd.spawn().map_err(|e| WorkerError::Spawn(e.to_string()))?;
        let stdin = child.stdin.take().ok_or_else(|| WorkerError::Spawn("no stdin".into()))?;
        let stdout = child.stdout.take().ok_or_else(|| WorkerError::Spawn("no stdout".into()))?;
        let mut stderr = child.stderr.take().ok_or_else(|| WorkerError::Spawn("no stderr".into()))?;
        let pending: Pending = Arc::default();
        let poisoned = Arc::new(AtomicBool::new(false));
        let tail = Arc::new(Mutex::new(Vec::new()));

        // stderr: a bounded tail for diagnostics (the worker writes no message text there).
        let t = tail.clone();
        tokio::spawn(async move {
            let mut buf = [0u8; 1024];
            while let Ok(n) = stderr.read(&mut buf).await {
                if n == 0 { break; }
                let mut v = t.lock().unwrap();
                v.extend_from_slice(&buf[..n]);
                let over = v.len().saturating_sub(STDERR_TAIL);
                if over > 0 { v.drain(..over); }
            }
        });

        // stdout: responses to pending calls, events to the service.
        let (p, poison) = (pending.clone(), poisoned.clone());
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            let reason = loop {
                line.clear();
                match (&mut reader).take(MAX_LINE as u64 + 1).read_line(&mut line).await {
                    Ok(0) => break "it exited".to_string(),
                    Ok(_) if line.len() > MAX_LINE || !line.ends_with('\n') => break poison_now(&poison, "line too long"),
                    Ok(_) => {}
                    Err(_) => break poison_now(&poison, "unreadable output"),
                }
                match route(&line, &p) {
                    Ok(Some(ev)) => { let _ = events.send(ev); }
                    Ok(None) => {}
                    Err(why) => break poison_now(&poison, why),
                }
            };
            for (_, tx) in p.lock().unwrap().drain() { let _ = tx.send(Err(WorkerError::Gone(reason.clone()))); }
            let _ = events.send(WorkerEvent::Exited(reason));
        });

        Ok(MeshWorker { child, stdin, pending, next: 0, poisoned, stderr: tail, home })
    }

    pub fn stderr_tail(&self) -> String { String::from_utf8_lossy(&self.stderr.lock().unwrap()).into_owned() }

    pub async fn call(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value, WorkerError> {
        if self.poisoned.load(Ordering::SeqCst) { return Err(WorkerError::Poisoned("earlier violation".into())); }
        self.next += 1;
        let id = self.next;
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let line = format!("{}\n", json!({ "v": PROTOCOL, "id": id, "method": method, "params": params }));
        if self.stdin.write_all(line.as_bytes()).await.is_err() || self.stdin.flush().await.is_err() {
            self.pending.lock().unwrap().remove(&id);
            return Err(WorkerError::Gone("its input closed".into()));
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err(WorkerError::Gone("it stopped".into())),
            Err(_) => { self.pending.lock().unwrap().remove(&id); Err(WorkerError::Timeout) }
        }
    }

    pub async fn shutdown(mut self) {
        let _ = tokio::time::timeout(Duration::from_secs(3), self.call("shutdown", json!({}), Duration::from_secs(3))).await;
        let _ = self.child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(3), self.child.wait()).await;
    }
}

fn poison_now(flag: &AtomicBool, why: &str) -> String { flag.store(true, Ordering::SeqCst); format!("protocol violation: {why}") }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Response { v: u64, id: u64, ok: bool, #[serde(default)] result: Option<Value>, #[serde(default)] error: Option<RemoteError> }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RemoteError { code: String, message: String }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EventLine { v: u64, event: String, data: Value }

/// One stdout line: a response (handed to its caller) or an event. Err = protocol violation.
fn route(line: &str, pending: &Pending) -> Result<Option<WorkerEvent>, &'static str> {
    let v: Value = serde_json::from_str(line).map_err(|_| "not JSON")?;
    if v.get("event").is_some() {
        let e: EventLine = serde_json::from_value(v).map_err(|_| "malformed event")?;
        if e.v != PROTOCOL { return Err("wrong protocol version"); }
        let ev = match e.event.as_str() {
            "connection" => WorkerEvent::Connection(serde_json::from_value(e.data).map_err(|_| "malformed connection event")?),
            "text" => WorkerEvent::Text(serde_json::from_value(e.data).map_err(|_| "malformed text event")?),
            "ack" => WorkerEvent::Ack(serde_json::from_value(e.data).map_err(|_| "malformed ack event")?),
            "node" => WorkerEvent::Node(serde_json::from_value(e.data).map_err(|_| "malformed node event")?),
            _ => return Err("unknown event"),
        };
        return Ok(Some(ev));
    }
    let r: Response = serde_json::from_value(v).map_err(|_| "malformed response")?;
    if r.v != PROTOCOL { return Err("wrong protocol version"); }
    let Some(tx) = pending.lock().unwrap().remove(&r.id) else { return Err("response to no request") };
    let out = match (r.ok, r.result, r.error) {
        (true, Some(result), None) => Ok(result),
        (false, None, Some(e)) => Err(WorkerError::Remote { code: e.code.chars().filter(|c| c.is_ascii_uppercase() || *c == '_').take(40).collect(), message: e.message.chars().take(300).collect() }),
        _ => return Err("response with neither result nor error"),
    };
    let _ = tx.send(out);
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routing_accepts_the_contract_and_nothing_else() {
        let pending: Pending = Arc::default();
        let (tx, mut rx) = oneshot::channel();
        pending.lock().unwrap().insert(3, tx);
        assert_eq!(route(r#"{"v":1,"id":3,"ok":true,"result":{"packetId":9}}"#, &pending), Ok(None));
        assert_eq!(rx.try_recv().unwrap(), Ok(json!({ "packetId": 9 })));
        let ack = r#"{"v":1,"event":"ack","data":{"packetId":1,"from":2,"to":3,"channel":0,"pki":false,"requestId":9,"error":"NONE","implicit":true}}"#;
        assert!(matches!(route(ack, &pending), Ok(Some(WorkerEvent::Ack(a))) if a.request_id == 9 && a.implicit));
        for bad in [
            "not json",
            r#"{"v":1,"id":99,"ok":true,"result":{}}"#,                                           // no such request
            r#"{"v":2,"event":"connection","data":{"state":"connected"}}"#,                      // wrong version
            r#"{"v":1,"event":"text","data":{"from":1,"to":2,"channel":0,"pki":false,"viaMqtt":false,"secret":"x"}}"#, // unknown field
            r#"{"v":1,"event":"shell","data":{}}"#,                                              // unknown event
        ] {
            assert!(route(bad, &pending).is_err(), "{bad}");
        }
    }
}
