//! Squawk Messages (ADR-009): conversations through a Meshtastic node.
//!
//! One node session at a time, through the supervised worker (`worker.rs`). Incoming packets
//! become messages in the local store (deduplicated by sender + packet id); acknowledgements
//! move our messages' delivery states forward (store::mesh::advance). The UI hears about
//! changes through a sink (Tauri event "mesh-event").
//!
//! Transmissions happen only in `send` and `resend`, which run only when the user pressed Send
//! or Retry. Nothing here retries or sends on its own: queued messages wait for the user, and
//! a lost connection leaves "sending" messages "unconfirmed". Group changes (`add_group`,
//! `join_invite`) are called only after the user approved the exact change in the UI, and only
//! fill an empty secondary slot. Keys never reach this module except inside an invite link,
//! which is returned to the UI and never stored or audited.

pub mod settings;
pub mod team;
pub mod worker;

use crate::service::{lock, rejected, ServiceError};
use crate::store::mesh::{Conversation, MeshChannel, MeshIdentity, MeshNode, Message, Outgoing, Report, BROADCAST};
use crate::store::{AuditActor, Outcome, Store};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use worker::{LoraView, MeshWorker, Snapshot, Spec, WorkerError, WorkerEvent};

pub const MESHTASTIC_VERSION: &str = "2.7.11";
pub const TEXT_LIMIT_BYTES: usize = 200;
/// Airtime is shared: at most this many sends in the window below.
const BURST: usize = 5;
const BURST_WINDOW: Duration = Duration::from_secs(30);

#[derive(Debug, Clone)]
pub struct MeshConfig {
    /// The isolated venv with the official client (scripts/meshtastic-dev-setup.sh); needed for serial.
    pub venv_python: Option<PathBuf>,
    /// Any python3; enough for the simulated mesh.
    pub system_python: Option<PathBuf>,
    pub script: PathBuf,
    pub extra_env: Vec<(String, String)>,
    /// Where node backups are written before any settings change (ADR-010). The app sets it to
    /// <app data>/backups/meshtastic; without it, settings changes are refused.
    pub backup_dir: Option<PathBuf>,
    /// Where team kits (their keys) are kept: <app data>/meshtastic-teams.
    pub teams_dir: Option<PathBuf>,
}

impl MeshConfig {
    pub fn resolve() -> MeshConfig {
        let base = std::env::var_os("SQUAWK_MESHTASTIC_HOME").map(PathBuf::from).unwrap_or_else(|| {
            let user = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default();
            user.join(".cache").join("squawk").join("meshtastic")
        });
        let venv = base.join(MESHTASTIC_VERSION).join("venv").join(if cfg!(windows) { "Scripts/python.exe" } else { "bin/python" });
        let script = std::env::var_os("SQUAWK_MESHTASTIC_WORKER").map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../adapters/meshtastic/meshtastic_worker.py")));
        let system = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"].iter().map(PathBuf::from).find(|p| p.exists());
        let extra_env = std::env::var("SQUAWK_MESH_SIM_SPEED").ok().map(|v| vec![("SQUAWK_MESH_SIM_SPEED".to_string(), v)]).unwrap_or_default();
        MeshConfig { venv_python: venv.exists().then_some(venv), system_python: system, script, extra_env, backup_dir: None, teams_dir: None }
    }
}

pub type Sink = Arc<dyn Fn(MeshUiEvent) + Send + Sync>;

/// What the UI is told (Tauri event "mesh-event"). Never carries keys.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MeshUiEvent {
    #[serde(rename_all = "camelCase")]
    Connection { state: String, detail: Option<String>, device_id: Option<String> },
    #[serde(rename_all = "camelCase")]
    Message { message: Message },
    #[serde(rename_all = "camelCase")]
    Status { message: Message },
    #[serde(rename_all = "camelCase")]
    Nodes { device_id: String },
    #[serde(rename_all = "camelCase")]
    Conversations { device_id: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshStatus {
    /// The official client is set up (serial connections possible).
    pub installed: bool,
    pub simulator_available: bool,
    pub connected: bool,
    pub transport: Option<String>,
    pub device: Option<MeshIdentity>,
    pub channels: Vec<MeshChannel>,
    pub lora: Option<LoraView>,
    pub nodes: usize,
    pub queued: usize,
    /// The node used last time (for reading history while disconnected).
    pub last_device: Option<MeshIdentity>,
    pub text_limit_bytes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortInfo { pub port: String, pub description: Option<String>, pub likely: bool }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteLink { pub url: String, pub name: String, pub privacy: String }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvitePreview {
    pub token: String,
    pub channels: Vec<Value>,
    pub lora: Option<LoraView>,
    /// Radio-wide settings that differ from this node's (region, preset, frequency slot).
    pub differences: Vec<String>,
    pub free_slots: Vec<i64>,
}

struct Session { worker: MeshWorker, device: String, my_num: i64, transport: String, snapshot: Snapshot, sends: VecDeque<Instant> }

pub struct MeshService {
    cfg: MeshConfig,
    session: tokio::sync::Mutex<Option<Session>>,
    /// Bumped per session, so events from a closed session are ignored.
    generation: AtomicU64,
    /// Acknowledgements that arrived before we recorded the packet id (fast meshes).
    early: StdMutex<HashMap<(String, i64), Vec<Report>>>,
}

fn store_err(e: crate::store::StoreError) -> ServiceError { ServiceError::Store(e) }

fn worker_err(e: WorkerError) -> ServiceError {
    let code: &'static str = match e.code() {
        "NOT_CONNECTED" => "NOT_CONNECTED", "ALREADY_CONNECTED" => "ALREADY_CONNECTED", "NOT_INSTALLED" => "NOT_INSTALLED", "CONNECT_FAILED" => "CONNECT_FAILED",
        "TOO_LONG" => "TOO_LONG", "NO_CHANNEL" => "NO_CHANNEL", "SLOT_IN_USE" => "SLOT_IN_USE", "NAME_IN_USE" => "NAME_IN_USE", "INVITE_INVALID" => "INVITE_INVALID",
        "INVITE_EXPIRED" => "INVITE_EXPIRED", "BAD_REQUEST" => "BAD_REQUEST", "TIMEOUT" => "TIMEOUT", "WORKER_GONE" => "WORKER_GONE", "WORKER_POISONED" => "WORKER_POISONED",
        "STALE" => "STALE", "BLOCKED" => "BLOCKED", "WRITE_FAILED" => "WRITE_FAILED", "RESTART_TIMEOUT" => "RESTART_TIMEOUT", "BACKUP_FAILED" => "BACKUP_FAILED",
        "BACKUP_UNREADABLE" => "BACKUP_UNREADABLE", "WRONG_NODE" => "WRONG_NODE",
        _ => "MESH_ERROR",
    };
    rejected(code, e.to_string())
}

/// Text the user typed, checked against the packet limit.
pub fn checked_text(text: &str) -> Result<String, ServiceError> {
    let t = text.trim_end().to_string();
    if t.trim().is_empty() { return Err(rejected("BAD_REQUEST", "the message is empty")); }
    if t.len() > TEXT_LIMIT_BYTES { return Err(rejected("TOO_LONG", format!("a message can be at most {TEXT_LIMIT_BYTES} bytes (this one is {})", t.len()))); }
    if t.chars().any(|c| c.is_control() && c != '\n') { return Err(rejected("BAD_REQUEST", "the message contains control characters")); }
    Ok(t)
}

/// Radio-wide settings two nodes must share to hear the same group.
pub fn lora_differences(mine: &LoraView, theirs: &LoraView) -> Vec<String> {
    let mut out = vec![];
    if mine.region != theirs.region { out.push(format!("Region: this node uses {}, the group uses {}.", mine.region.as_deref().unwrap_or("?"), theirs.region.as_deref().unwrap_or("?"))); }
    let preset = |l: &LoraView| if l.use_preset.unwrap_or(true) { l.modem_preset.clone().unwrap_or_default() } else { "custom".into() };
    if preset(mine) != preset(theirs) { out.push(format!("Modem preset: this node uses {}, the group uses {}.", nice(&preset(mine)), nice(&preset(theirs)))); }
    if mine.channel_num.unwrap_or(0) != theirs.channel_num.unwrap_or(0) {
        out.push(format!("Frequency slot: this node uses slot {}, the group uses slot {}.", mine.channel_num.unwrap_or(0), theirs.channel_num.unwrap_or(0)));
    }
    out
}

fn nice(preset: &str) -> String {
    preset.split('_').map(|w| { let mut c = w.chars(); c.next().map(|f| f.to_string() + &c.as_str().to_lowercase()).unwrap_or_default() }).collect::<Vec<_>>().join(" ")
}

impl MeshService {
    pub fn new(cfg: MeshConfig) -> MeshService {
        MeshService { cfg, session: tokio::sync::Mutex::new(None), generation: AtomicU64::new(0), early: StdMutex::default() }
    }

    fn spec(&self, transport: &str) -> Result<Spec, ServiceError> {
        let python = match transport {
            "serial" => self.cfg.venv_python.clone().ok_or_else(|| rejected("NOT_INSTALLED", "the Meshtastic client is not set up yet (scripts/meshtastic-dev-setup.sh)"))?,
            _ => self.cfg.venv_python.clone().or_else(|| self.cfg.system_python.clone()).ok_or_else(|| rejected("NOT_INSTALLED", "Python 3 was not found"))?,
        };
        Ok(Spec { python, script: self.cfg.script.clone(), extra_env: self.cfg.extra_env.clone() })
    }

    pub async fn status(&self, store: &StdMutex<Store>) -> Result<MeshStatus, ServiceError> {
        let guard = self.session.lock().await;
        let st = lock(store)?;
        let last = st.mesh_devices().map_err(store_err)?.into_iter().next().map(|d| d.0);
        let base = MeshStatus { installed: self.cfg.venv_python.is_some(), simulator_available: self.cfg.venv_python.is_some() || self.cfg.system_python.is_some(),
            connected: false, transport: None, device: None, channels: vec![], lora: None, nodes: 0, queued: 0, last_device: last.clone(), text_limit_bytes: TEXT_LIMIT_BYTES };
        Ok(match guard.as_ref() {
            Some(s) => MeshStatus { connected: true, transport: Some(s.transport.clone()), device: Some(s.snapshot.identity.clone()), channels: st.mesh_channels(&s.device).map_err(store_err)?,
                lora: Some(s.snapshot.lora.clone()), nodes: st.mesh_nodes(&s.device).map_err(store_err)?.len(), queued: st.mesh_queued(&s.device).map_err(store_err)?.len(), ..base },
            None => {
                let (channels, queued) = match &last { Some(d) => (st.mesh_channels(&d.id).map_err(store_err)?, st.mesh_queued(&d.id).map_err(store_err)?.len()), None => (vec![], 0) };
                MeshStatus { channels, queued, ..base }
            }
        })
    }

    /// Serial ports that may be Meshtastic nodes. Needs the official client (pyserial).
    pub async fn discover(&self) -> Result<Vec<PortInfo>, ServiceError> {
        if self.cfg.venv_python.is_none() { return Ok(vec![]); }
        let (tx, _rx) = mpsc::unbounded_channel();
        let mut w = MeshWorker::spawn(&self.spec("serial")?, tx).await.map_err(worker_err)?;
        let r = w.call("discover", json!({}), Duration::from_secs(15)).await;
        w.shutdown().await;
        let v = r.map_err(worker_err)?;
        let ports = v["ports"].as_array().cloned().unwrap_or_default().iter().filter_map(|p| Some(PortInfo {
            port: p["port"].as_str()?.chars().take(200).collect(), description: p["description"].as_str().map(|d| d.chars().take(80).collect()), likely: p["likely"].as_bool().unwrap_or(false) })).collect();
        Ok(ports)
    }

    pub async fn connect(self: &Arc<Self>, store: Arc<StdMutex<Store>>, transport: &str, port: Option<&str>, sink: Sink) -> Result<MeshStatus, ServiceError> {
        if !matches!(transport, "serial" | "simulator") { return Err(rejected("BAD_REQUEST", "transport is serial or simulator")); }
        let mut guard = self.session.lock().await;
        if guard.is_some() { return Err(rejected("ALREADY_CONNECTED", "a node is already connected; disconnect it first")); }
        let (tx, rx) = mpsc::unbounded_channel();
        let mut worker = MeshWorker::spawn(&self.spec(transport)?, tx).await.map_err(worker_err)?;
        let hello = worker.call("hello", json!({}), Duration::from_secs(15)).await.map_err(worker_err)?;
        if hello["protocol"].as_u64() != Some(worker::PROTOCOL) { worker.shutdown().await; return Err(rejected("WORKER_POISONED", "the Meshtastic worker speaks another protocol version")); }
        let params = match port { Some(p) => json!({ "transport": transport, "port": p }), None => json!({ "transport": transport }) };
        let timeout = if transport == "serial" { Duration::from_secs(90) } else { Duration::from_secs(15) };
        let snap = match worker.call("connect", params, timeout).await {
            Ok(v) => v,
            Err(e) => { worker.shutdown().await; return Err(worker_err(e)); }
        };
        let snapshot: Snapshot = serde_json::from_value(snap).map_err(|_| rejected("WORKER_POISONED", "the node's description did not match the protocol"))?;
        let device = snapshot.identity.id.clone();
        if !device.starts_with('!') || device.len() > 16 { worker.shutdown().await; return Err(rejected("WORKER_POISONED", "the node reported an invalid id")); }
        {
            let mut st = lock(&store)?;
            st.mesh_upsert_device(&snapshot.identity, transport).map_err(store_err)?;
            st.mesh_replace_channels(&device, &snapshot.channels).map_err(store_err)?;
            st.mesh_upsert_nodes(&device, &snapshot.nodes).map_err(store_err)?;
            for c in snapshot.channels.iter().filter(|c| c.role != "DISABLED") { st.mesh_group_conversation(&device, c.index, &c.name).map_err(store_err)?; }
            let _ = st.append_audit(AuditActor::User, "mesh.connect", Some(&device), Outcome::Ok, json!({ "transport": transport, "firmware": snapshot.identity.firmware }));
        }
        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let my_num = snapshot.identity.num;
        *guard = Some(Session { worker, device: device.clone(), my_num, transport: transport.into(), snapshot, sends: VecDeque::new() });
        drop(guard);
        let this = self.clone();
        let (s2, sink2, dev2) = (store.clone(), sink.clone(), device.clone());
        tokio::spawn(async move { this.event_loop(gen, rx, s2, dev2, my_num, sink2).await });
        sink(MeshUiEvent::Connection { state: "connected".into(), detail: None, device_id: Some(device) });
        self.status(&store).await
    }

    async fn event_loop(self: Arc<Self>, gen: u64, mut rx: mpsc::UnboundedReceiver<WorkerEvent>, store: Arc<StdMutex<Store>>, device: String, my_num: i64, sink: Sink) {
        while let Some(ev) = rx.recv().await {
            if self.generation.load(Ordering::SeqCst) != gen { break; }
            match ev {
                WorkerEvent::Text(t) => self.on_text(&store, &device, my_num, t, &sink),
                WorkerEvent::Ack(a) => {
                    let report = Report::Ack { from: a.from, implicit: a.implicit, error: a.error, pki: a.pki };
                    self.on_report(&store, &device, a.request_id, report, &sink);
                }
                WorkerEvent::Node(n) if n.num == my_num => {} // our own node is not a contact
                WorkerEvent::Node(n) => {
                    if lock(&store).and_then(|mut st| st.mesh_upsert_nodes(&device, &[n]).map_err(store_err)).is_ok() { sink(MeshUiEvent::Nodes { device_id: device.clone() }); }
                }
                WorkerEvent::Connection(c) if c.state == "lost" => { self.end(gen, &store, &device, "lost", c.detail, &sink).await; break; }
                WorkerEvent::Connection(_) => {}
                WorkerEvent::Exited(reason) => { self.end(gen, &store, &device, "lost", Some(format!("The Meshtastic worker stopped: {reason}.")), &sink).await; break; }
            }
        }
    }

    fn on_text(&self, store: &StdMutex<Store>, device: &str, my_num: i64, t: worker::TextEvent, sink: &Sink) {
        let Some(text) = t.text.filter(|x| !x.trim().is_empty()) else { return };
        let Ok(mut st) = lock(store) else { return };
        let conversation = if t.to == BROADCAST {
            let Ok(chans) = st.mesh_channels(device) else { return };
            let Some(ch) = chans.into_iter().find(|c| c.index == t.channel && c.role != "DISABLED") else { return };
            st.mesh_group_conversation(device, t.channel, &ch.name)
        } else if t.to == my_num {
            // A sender we have not heard a node-info packet from yet still gets a conversation.
            let _ = st.mesh_upsert_nodes(device, &[MeshNode { num: t.from, id: format!("!{:08x}", t.from & 0xFFFF_FFFF), long_name: None, short_name: None, hw_model: None,
                last_heard: t.rx_time, snr: t.snr, hops_away: t.hops, has_public_key: false, alias: None }]);
            st.mesh_direct_conversation(device, t.from)
        } else {
            return;
        };
        let Ok(conversation) = conversation else { return };
        let incoming = crate::store::mesh::Incoming { packet_id: t.packet_id, from: t.from, to: t.to, channel: t.channel, text: &text, rx_time: t.rx_time, hops: t.hops, snr: t.snr, via_mqtt: t.via_mqtt };
        if let Ok(Some(m)) = st.mesh_insert_incoming(device, &conversation, &incoming) {
            drop(st);
            sink(MeshUiEvent::Message { message: m });
        }
    }

    fn on_report(&self, store: &StdMutex<Store>, device: &str, packet_id: i64, report: Report, sink: &Sink) {
        let Ok(mut st) = lock(store) else { return };
        match st.mesh_report(device, packet_id, &report) {
            Ok(Some(m)) => { drop(st); sink(MeshUiEvent::Status { message: m }); }
            Ok(None) => {
                // Not ours yet (the send call has not returned): keep it briefly.
                let mut early = self.early.lock().unwrap();
                if early.len() < 64 { early.entry((device.to_string(), packet_id)).or_default().push(report); }
            }
            Err(_) => {}
        }
    }

    /// The session ended (lost or closed): drop the worker, leave "sending" messages "unconfirmed".
    async fn end(&self, gen: u64, store: &StdMutex<Store>, device: &str, state: &str, detail: Option<String>, sink: &Sink) {
        let taken = {
            let mut guard = self.session.lock().await;
            if self.generation.load(Ordering::SeqCst) != gen { None } else { guard.take() }
        };
        if let Some(s) = taken { s.worker.shutdown().await; }
        if let Ok(mut st) = lock(store) {
            let changed = st.mesh_disconnected(device).unwrap_or_default();
            let _ = st.append_audit(AuditActor::System, "mesh.disconnect", Some(device), Outcome::Ok, json!({ "state": state }));
            drop(st);
            for m in changed { sink(MeshUiEvent::Status { message: m }); }
        }
        sink(MeshUiEvent::Connection { state: state.into(), detail, device_id: Some(device.to_string()) });
    }

    pub async fn disconnect(&self, store: &StdMutex<Store>, sink: Sink) -> Result<(), ServiceError> {
        let device = self.session.lock().await.as_ref().map(|s| s.device.clone());
        let gen = self.generation.load(Ordering::SeqCst);
        if let Some(d) = device { self.end(gen, store, &d, "closed", None, &sink).await; }
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    /// Where a conversation's messages go: (device, to, channel, kind, group name).
    #[allow(clippy::type_complexity)]
    fn target(st: &Store, conversation: &str) -> Result<(String, i64, i64, String, Option<String>), ServiceError> {
        let t = st.mesh_conversation_target(conversation).map_err(store_err)?.ok_or_else(|| rejected("NOT_FOUND", "no such conversation"))?;
        Ok(match t.kind.as_str() {
            "direct" => (t.device, t.peer.unwrap_or(0), 0, t.kind, None),
            _ => (t.device, BROADCAST, t.index.unwrap_or(0), t.kind, t.name),
        })
    }

    /// The user pressed Send: transmit through the connected node.
    pub async fn send(&self, store: &StdMutex<Store>, conversation: &str, text: &str) -> Result<Message, ServiceError> {
        let text = checked_text(text)?;
        let mut guard = self.session.lock().await;
        let (device, to, channel, kind, name) = Self::target(&*lock(store)?, conversation)?;
        let s = guard.as_mut().filter(|s| s.device == device).ok_or_else(|| rejected("NOT_CONNECTED", "this conversation's node is not connected; save it to send later"))?;
        if kind == "group" {
            let chans = lock(store)?.mesh_channels(&device).map_err(store_err)?;
            if !chans.iter().any(|c| c.index == channel && c.role != "DISABLED" && Some(&c.name) == name.as_ref()) {
                return Err(rejected("NO_CHANNEL", "this group is no longer set up on the node"));
            }
        }
        Self::check_burst(s)?;
        let msg = {
            let mut st = lock(store)?;
            let m = st.mesh_insert_outgoing(&device, conversation, &Outgoing { from: s.my_num, to, channel, text: &text, status: "sending" }).map_err(store_err)?;
            let _ = st.append_audit(AuditActor::User, "mesh.send", Some(&device), Outcome::Ok, json!({ "message": m.id, "to": if to == BROADCAST { "broadcast".into() } else { format!("!{:08x}", to) }, "channel": channel, "bytes": text.len() }));
            m
        };
        Ok(self.transmit(s, store, msg).await)
    }

    /// The user pressed Retry (failed or unconfirmed) or Send (queued).
    pub async fn resend(&self, store: &StdMutex<Store>, message_id: &str) -> Result<Message, ServiceError> {
        let mut guard = self.session.lock().await;
        let current = lock(store)?.mesh_message(message_id).map_err(store_err)?.ok_or_else(|| rejected("NOT_FOUND", "no such message"))?;
        let (device, ..) = Self::target(&*lock(store)?, &current.conversation_id)?;
        let s = guard.as_mut().filter(|s| s.device == device).ok_or_else(|| rejected("NOT_CONNECTED", "this conversation's node is not connected"))?;
        Self::check_burst(s)?;
        let msg = {
            let mut st = lock(store)?;
            let m = st.mesh_resend(message_id).map_err(store_err)?;
            let _ = st.append_audit(AuditActor::User, "mesh.send", Some(&device), Outcome::Ok, json!({ "message": m.id, "attempt": m.attempts, "channel": m.channel_index, "bytes": m.text.len() }));
            m
        };
        Ok(self.transmit(s, store, msg).await)
    }

    fn check_burst(s: &mut Session) -> Result<(), ServiceError> {
        let now = Instant::now();
        while s.sends.front().is_some_and(|t| now.duration_since(*t) > BURST_WINDOW) { s.sends.pop_front(); }
        if s.sends.len() >= BURST { return Err(rejected("RATE_LIMIT", "the mesh's airtime is shared: wait a few seconds before sending more")); }
        s.sends.push_back(now);
        Ok(())
    }

    async fn transmit(&self, s: &mut Session, store: &StdMutex<Store>, msg: Message) -> Message {
        let to = if msg.to_num == BROADCAST { json!("broadcast") } else { json!(msg.to_num) };
        let r = s.worker.call("send_text", json!({ "text": msg.text, "to": to, "channel": msg.channel_index }), Duration::from_secs(20)).await;
        let Ok(mut st) = lock(store) else { return msg };
        match r.as_ref().map(|v| v["packetId"].as_i64()) {
            Ok(Some(pid)) => {
                let _ = st.mesh_set_sent(&msg.id, pid);
                let early = self.early.lock().unwrap().remove(&(s.device.clone(), pid)).unwrap_or_default();
                for report in early { let _ = st.mesh_report(&s.device, pid, &report); }
            }
            Ok(None) => { let _ = st.mesh_set_failed(&msg.id, "The node did not accept the message."); }
            Err(e) => { let _ = st.mesh_set_failed(&msg.id, &e.to_string()); }
        }
        st.mesh_message(&msg.id).ok().flatten().unwrap_or(msg)
    }

    /// Saved to send later (no node connected). It is NOT sent until the user sends it.
    pub fn queue(&self, store: &StdMutex<Store>, conversation: &str, text: &str) -> Result<Message, ServiceError> {
        let text = checked_text(text)?;
        let mut st = lock(store)?;
        let (device, to, channel, ..) = Self::target(&st, conversation)?;
        let me = st.mesh_devices().map_err(store_err)?.into_iter().find(|d| d.0.id == device).map(|d| d.0.num).unwrap_or(0);
        st.mesh_insert_outgoing(&device, conversation, &Outgoing { from: me, to, channel, text: &text, status: "queued" }).map_err(store_err)
    }

    // ---- groups ----------------------------------------------------------------------------

    fn session_for<'a>(guard: &'a mut Option<Session>, device: &str) -> Result<&'a mut Session, ServiceError> {
        guard.as_mut().filter(|s| s.device == device).ok_or_else(|| rejected("NOT_CONNECTED", "connect the node you approved this change for"))
    }

    async fn refresh(s: &mut Session, store: &StdMutex<Store>) -> Result<(), ServiceError> {
        let v = s.worker.call("refresh", json!({}), Duration::from_secs(20)).await.map_err(worker_err)?;
        let snap: Snapshot = serde_json::from_value(v).map_err(|_| rejected("WORKER_POISONED", "the node's description did not match the protocol"))?;
        let mut st = lock(store)?;
        st.mesh_replace_channels(&s.device, &snap.channels).map_err(store_err)?;
        st.mesh_upsert_nodes(&s.device, &snap.nodes).map_err(store_err)?;
        s.snapshot = snap;
        Ok(())
    }

    /// Writes a new group into an empty slot. Called only after the user approved this exact
    /// change (device, slot, name, privacy) in the UI.
    pub async fn add_group(&self, store: &StdMutex<Store>, device: &str, index: i64, name: &str, privacy: &str, sink: &Sink) -> Result<MeshChannel, ServiceError> {
        let mut guard = self.session.lock().await;
        let s = Self::session_for(&mut guard, device)?;
        let r = s.worker.call("add_group", json!({ "index": index, "name": name, "privacy": privacy }), Duration::from_secs(30)).await;
        let outcome = if r.is_ok() { Outcome::Ok } else { Outcome::Error };
        let _ = lock(store)?.append_audit(AuditActor::User, "mesh.group.add", Some(device), outcome, json!({ "slot": index, "name": name, "privacy": privacy }));
        let v = r.map_err(worker_err)?;
        Self::refresh(s, store).await?;
        let ch: MeshChannel = serde_json::from_value(v["channel"].clone()).map_err(|_| rejected("WORKER_POISONED", "unexpected answer"))?;
        lock(store)?.mesh_group_conversation(device, ch.index, &ch.name).map_err(store_err)?;
        sink(MeshUiEvent::Conversations { device_id: device.into() });
        Ok(ch)
    }

    /// The invite link for a group (it carries the group's key: shown once, never stored).
    pub async fn invite(&self, store: &StdMutex<Store>, index: i64) -> Result<InviteLink, ServiceError> {
        let mut guard = self.session.lock().await;
        let s = guard.as_mut().ok_or_else(|| rejected("NOT_CONNECTED", "connect your node to share a group"))?;
        let v = s.worker.call("invite", json!({ "index": index }), Duration::from_secs(20)).await.map_err(worker_err)?;
        let _ = lock(store)?.append_audit(AuditActor::User, "mesh.invite", Some(&s.device), Outcome::Ok, json!({ "slot": index }));
        Ok(InviteLink { url: v["url"].as_str().unwrap_or_default().chars().take(1024).collect(), name: v["name"].as_str().unwrap_or_default().into(),
            privacy: v["privacy"].as_str().unwrap_or_default().into() })
    }

    /// Reads an invite (the key stays in the worker) and compares its radio settings with ours.
    pub async fn parse_invite(&self, url: &str) -> Result<InvitePreview, ServiceError> {
        let mut guard = self.session.lock().await;
        let s = guard.as_mut().ok_or_else(|| rejected("NOT_CONNECTED", "connect your node to join a group"))?;
        let v = s.worker.call("parse_invite", json!({ "url": url }), Duration::from_secs(10)).await.map_err(worker_err)?;
        let lora: Option<LoraView> = serde_json::from_value(v["lora"].clone()).ok();
        let differences = lora.as_ref().map(|l| lora_differences(&s.snapshot.lora, l)).unwrap_or_default();
        let free_slots = s.snapshot.channels.iter().filter(|c| c.role == "DISABLED" && c.index >= 1).map(|c| c.index).collect();
        Ok(InvitePreview { token: v["token"].as_str().unwrap_or_default().into(), channels: v["channels"].as_array().cloned().unwrap_or_default(), lora, differences, free_slots })
    }

    /// Adds a group from an invite into an empty slot, after the user approved it. Refused when
    /// the radio-wide settings differ (Squawk does not change those).
    pub async fn join_invite(&self, store: &StdMutex<Store>, device: &str, token: &str, channel: i64, index: i64, sink: &Sink) -> Result<MeshChannel, ServiceError> {
        let mut guard = self.session.lock().await;
        let s = Self::session_for(&mut guard, device)?;
        let r = s.worker.call("join_invite", json!({ "token": token, "channel": channel, "index": index }), Duration::from_secs(30)).await;
        let _ = lock(store)?.append_audit(AuditActor::User, "mesh.group.join", Some(device), if r.is_ok() { Outcome::Ok } else { Outcome::Error }, json!({ "slot": index }));
        let v = r.map_err(worker_err)?;
        Self::refresh(s, store).await?;
        let ch: MeshChannel = serde_json::from_value(v["channel"].clone()).map_err(|_| rejected("WORKER_POISONED", "unexpected answer"))?;
        lock(store)?.mesh_group_conversation(device, ch.index, &ch.name).map_err(store_err)?;
        sink(MeshUiEvent::Conversations { device_id: device.into() });
        Ok(ch)
    }

    // ---- reading -----------------------------------------------------------------------------

    /// The connected node, or the one used last (history stays readable while disconnected).
    pub async fn current_device(&self, store: &StdMutex<Store>) -> Result<Option<String>, ServiceError> {
        if let Some(s) = self.session.lock().await.as_ref() { return Ok(Some(s.device.clone())); }
        Ok(lock(store)?.mesh_devices().map_err(store_err)?.into_iter().next().map(|d| d.0.id))
    }

    pub async fn conversations(&self, store: &StdMutex<Store>) -> Result<Vec<Conversation>, ServiceError> {
        match self.current_device(store).await? { Some(d) => lock(store)?.mesh_conversations(&d).map_err(store_err), None => Ok(vec![]) }
    }

    pub async fn nodes(&self, store: &StdMutex<Store>) -> Result<Vec<MeshNode>, ServiceError> {
        match self.current_device(store).await? { Some(d) => lock(store)?.mesh_nodes(&d).map_err(store_err), None => Ok(vec![]) }
    }

    /// The conversation with a node (created if needed), for "new message".
    pub async fn open_direct(&self, store: &StdMutex<Store>, num: i64) -> Result<String, ServiceError> {
        let device = self.current_device(store).await?.ok_or_else(|| rejected("NOT_CONNECTED", "connect a node first"))?;
        let mut st = lock(store)?;
        if !st.mesh_nodes(&device).map_err(store_err)?.iter().any(|n| n.num == num) { return Err(rejected("NOT_FOUND", "that node is not in this node's list")); }
        st.mesh_direct_conversation(&device, num).map_err(store_err)
    }

    pub async fn set_alias(&self, store: &StdMutex<Store>, num: i64, alias: Option<&str>) -> Result<(), ServiceError> {
        let device = self.current_device(store).await?.ok_or_else(|| rejected("NOT_FOUND", "no node yet"))?;
        lock(store)?.mesh_set_alias(&device, num, alias).map_err(store_err)
    }
}

#[cfg(test)]
mod tests;
