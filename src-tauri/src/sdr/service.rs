//! Core side of the SDR worker (Phase 4, ADR-004). The core starts the worker with a
//! scrubbed environment, sends it typed requests, and treats everything it prints as
//! untrusted: each line is parsed strictly and checked against the session before it
//! reaches the UI. The core, not the worker, decides whether the UI may show LIVE:
//! only for a hardware session whose samples arrive at ≥ 90 % of the requested rate.

use super::dsp::{Mode, AUDIO_RATE};
use super::engine::{SourceSpec, StartParams};
use crate::service::{rejected, ServiceError};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MAX_LINE: usize = 256 * 1024;
const SPECTRUM_BINS: usize = 1024;
const DISCOVER_TIMEOUT: Duration = Duration::from_secs(10);
const STOP_GRACE: Duration = Duration::from_secs(2);
/// Environment the worker may inherit (everything else, including DYLD_*/LD_*, is dropped).
/// `SQUAWK_SOAPY_LIB` is honoured by development builds only (see soapy.rs).
const PASS_ENV: [&str; 3] = ["SQUAWK_SOAPY_LIB", "SOAPY_SDR_ROOT", "SOAPY_SDR_PLUGIN_PATH"];

#[derive(Debug, Clone)]
pub enum Launcher {
    Process { program: PathBuf, args: Vec<String> },
    /// The worker's `serve` on a thread, over OS pipes (tests).
    #[cfg(test)]
    InProcess,
    /// Canned worker output (protocol tests); `hold` keeps it open until the session stops.
    #[cfg(test)]
    Script { lines: Vec<String>, hold: bool },
}

impl Launcher {
    pub fn current_exe() -> Result<Launcher, String> {
        let program = std::env::current_exe().map_err(|e| format!("cannot locate the Squawk executable: {}", e.kind()))?;
        Ok(Launcher::Process { program, args: vec![super::worker::FLAG.to_string()] })
    }
}

// ---- events from the worker, parsed strictly ----

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Device { pub index: usize, pub driver: String, pub label: String, pub manufacturer: Option<String>, pub product: Option<String>, pub tuner: Option<String> }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StatusEvent { pub state: String, pub kind: String, pub label: String, pub rate_hz: u32, pub center_hz: f64, pub gain_db: Option<f64>, pub gain_range: Option<(f64, f64)>, pub mode: Mode, pub offset_hz: f64 }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Stats { pub samples_per_sec: f64, pub expected_per_sec: f64, pub total_samples: u64, pub overflows: u64, pub dropped_buffers: u64, pub timeouts: u64, pub cpu_pct: f32, pub frame_ms: f32, pub queue: usize, pub pilot_db: Option<f32>, pub level_dbfs: f32 }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Recording { pub state: String, pub path: String, pub seconds: f64, pub bytes: u64, pub reason: Option<String> }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum WorkerEvent {
    Hello { protocol: u32 },
    Devices { soapy: bool, devices: Vec<Device>, error: Option<String> },
    Status(StatusEvent),
    Spectrum { seq: u64, center_hz: f64, rate_hz: u32, min_db: f32, range_db: f32, bins: String },
    Audio { seq: u64, rate: u32, pcm: String, level_dbfs: f32 },
    Stats(Stats),
    Recording(Recording),
    Error { code: String, message: String },
}

fn text_ok(s: &str, max: usize) -> bool { s.chars().count() <= max && !s.chars().any(|c| c.is_control()) }
fn finite(v: &[f64]) -> bool { v.iter().all(|x| x.is_finite()) }

/// Checks one worker event against the session it belongs to.
pub fn validate(ev: &WorkerEvent, kind: &str, rate: u32, recordings: Option<&Path>) -> Result<(), String> {
    match ev {
        WorkerEvent::Hello { protocol } => if *protocol != super::worker::PROTOCOL { return Err(format!("worker protocol {protocol}")) },
        WorkerEvent::Devices { devices, error, .. } => {
            if devices.len() > 16 { return Err("too many devices".into()); }
            for d in devices { for s in [Some(&d.driver), Some(&d.label), d.manufacturer.as_ref(), d.product.as_ref(), d.tuner.as_ref()].into_iter().flatten() { if !text_ok(s, 120) { return Err("bad device text".into()); } } }
            if error.as_deref().is_some_and(|e| !text_ok(e, 500)) { return Err("bad error text".into()); }
        }
        WorkerEvent::Status(s) => {
            if !["starting", "streaming", "stopped", "lost", "error"].contains(&s.state.as_str()) { return Err(format!("unknown state {}", s.state)); }
            if s.kind != kind { return Err(format!("worker reported a {} session for a {kind} request", s.kind)); }
            if s.rate_hz != rate || !text_ok(&s.label, 120) { return Err("status does not match the session".into()); }
            if !finite(&[s.center_hz, s.offset_hz, s.gain_db.unwrap_or(0.0)]) || s.offset_hz.abs() > rate as f64 / 2.0 { return Err("bad status numbers".into()); }
        }
        WorkerEvent::Spectrum { rate_hz, min_db, range_db, bins, center_hz, .. } => {
            if *rate_hz != rate || !finite(&[*center_hz, *min_db as f64, *range_db as f64]) { return Err("spectrum does not match the session".into()); }
            match base64::engine::general_purpose::STANDARD.decode(bins) { Ok(b) if b.len() == SPECTRUM_BINS => {}, _ => return Err("bad spectrum frame".into()) }
        }
        WorkerEvent::Audio { rate, pcm, level_dbfs, .. } => {
            if *rate != AUDIO_RATE || !level_dbfs.is_finite() { return Err("bad audio chunk".into()); }
            match base64::engine::general_purpose::STANDARD.decode(pcm) { Ok(b) if b.len() % 2 == 0 && b.len() <= 2 * AUDIO_RATE as usize => {}, _ => return Err("bad audio chunk".into()) }
        }
        WorkerEvent::Stats(s) => if !finite(&[s.samples_per_sec, s.expected_per_sec, s.cpu_pct as f64, s.frame_ms as f64, s.level_dbfs as f64, s.pilot_db.unwrap_or(0.0) as f64]) || s.samples_per_sec < 0.0 { return Err("bad statistics".into()) },
        WorkerEvent::Recording(r) => {
            if !["recording", "saved"].contains(&r.state.as_str()) || !r.seconds.is_finite() || r.reason.as_deref().is_some_and(|t| !text_ok(t, 200)) { return Err("bad recording event".into()); }
            let p = Path::new(&r.path);
            if p.extension().is_none_or(|x| x != "wav") || recordings.is_some_and(|dir| p.parent() != Some(dir)) { return Err("recording outside the recordings folder".into()); }
        }
        WorkerEvent::Error { code, message } => if !(code.len() <= 40 && code.chars().all(|c| c.is_ascii_uppercase() || c == '_') && text_ok(message, 500)) { return Err("bad error event".into()) },
    }
    Ok(())
}

// ---- state shown to the UI ----

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SdrStatus {
    /// idle | starting | streaming | stopping | stopped | lost | error
    pub state: String,
    pub session: u64,
    pub kind: Option<&'static str>,
    /// Set by the core only: hardware session, streaming, samples ≥ 90 % of the rate.
    pub live: bool,
    pub label: Option<String>,
    pub rate_hz: Option<u32>,
    pub center_hz: Option<f64>,
    pub gain_db: Option<f64>,
    pub gain_range: Option<(f64, f64)>,
    pub mode: Mode,
    pub offset_hz: f64,
    pub stats: Option<Stats>,
    /// The current or last recording; `path` is the file name only.
    pub recording: Option<Recording>,
    pub last_error: Option<(String, String)>,
}

impl Default for SdrStatus {
    fn default() -> Self { SdrStatus { state: "idle".into(), session: 0, kind: None, live: false, label: None, rate_hz: None, center_hz: None, gain_db: None, gain_range: None, mode: Mode::Off, offset_hz: 0.0, stats: None, recording: None, last_error: None } }
}

/// What the UI receives for every accepted worker event.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiEvent { pub session: u64, pub live: bool, pub kind: &'static str, #[serde(flatten)] pub event: WorkerEvent }

pub type Sink = Arc<dyn Fn(UiEvent) + Send + Sync>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovery { pub soapy: bool, pub devices: Vec<Device>, pub error: Option<String> }

fn file_name(path: &str) -> String { Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default() }

/// Applies an accepted event to the status; returns the event as the UI should see it.
fn apply(st: &mut SdrStatus, mut ev: WorkerEvent, kind: &'static str) -> WorkerEvent {
    match &mut ev {
        WorkerEvent::Status(s) => {
            st.state = s.state.clone(); st.label = Some(s.label.clone()); st.rate_hz = Some(s.rate_hz); st.center_hz = Some(s.center_hz);
            st.gain_db = s.gain_db; st.gain_range = s.gain_range; st.mode = s.mode; st.offset_hz = s.offset_hz;
            if s.state != "streaming" { st.live = false; }
        }
        WorkerEvent::Stats(s) => {
            st.live = kind == "hardware" && st.state == "streaming" && s.expected_per_sec > 0.0 && s.samples_per_sec >= 0.9 * s.expected_per_sec;
            st.stats = Some(s.clone());
        }
        WorkerEvent::Recording(r) => { r.path = file_name(&r.path); st.recording = Some(r.clone()); }
        WorkerEvent::Error { code, message } => st.last_error = Some((code.clone(), message.clone())),
        _ => {}
    }
    ev
}

struct Session {
    id: u64,
    input: Box<dyn Write + Send>,
    child: Option<Child>,
    threads: Vec<std::thread::JoinHandle<()>>,
}

struct Inner { next: u64, session: Option<Session>, status: SdrStatus, discovered: Option<Vec<Device>> }

pub struct SdrService { launcher: Result<Launcher, String>, recordings: Option<PathBuf>, inner: Arc<Mutex<Inner>> }

type Spawned = (Box<dyn Write + Send>, Box<dyn Read + Send>, Option<Child>, Option<std::thread::JoinHandle<()>>);

impl SdrService {
    pub fn new(launcher: Result<Launcher, String>, recordings: Option<PathBuf>) -> SdrService {
        SdrService { launcher, recordings, inner: Arc::new(Mutex::new(Inner { next: 1, session: None, status: SdrStatus::default(), discovered: None })) }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Inner>, ServiceError> { self.inner.lock().map_err(|_| rejected("SDR_INTERNAL", "receiver state lock poisoned")) }

    fn spawn(&self) -> Result<Spawned, ServiceError> {
        let launcher = self.launcher.as_ref().map_err(|e| rejected("SDR_UNAVAILABLE", e.clone()))?;
        match launcher {
            Launcher::Process { program, args } => {
                let mut cmd = Command::new(program);
                cmd.args(args).env_clear().env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin").current_dir("/")
                    .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
                for k in PASS_ENV { if let Ok(v) = std::env::var(k) { cmd.env(k, v); } }
                let mut child = cmd.spawn().map_err(|e| rejected("SDR_UNAVAILABLE", format!("could not start the receiver process: {}", e.kind())))?;
                let input = child.stdin.take().ok_or_else(|| rejected("SDR_UNAVAILABLE", "no worker input"))?;
                let output = child.stdout.take().ok_or_else(|| rejected("SDR_UNAVAILABLE", "no worker output"))?;
                Ok((Box::new(input), Box::new(output), Some(child), None))
            }
            #[cfg(test)]
            Launcher::InProcess => {
                let (req_r, req_w) = std::io::pipe().map_err(|_| rejected("SDR_UNAVAILABLE", "pipe"))?;
                let (resp_r, resp_w) = std::io::pipe().map_err(|_| rejected("SDR_UNAVAILABLE", "pipe"))?;
                let t = std::thread::spawn(move || { super::worker::serve(BufReader::new(req_r), resp_w); });
                Ok((Box::new(req_w), Box::new(resp_r), None, Some(t)))
            }
            #[cfg(test)]
            Launcher::Script { lines, hold } => {
                let text = lines.iter().map(|l| format!("{l}\n")).collect::<String>();
                let (tx, rx) = std::sync::mpsc::channel::<()>();
                let out = std::io::Cursor::new(text.into_bytes());
                let out: Box<dyn Read + Send> = if *hold { Box::new(out.chain(test_io::HoldOpen(rx))) } else { Box::new(out) };
                Ok((Box::new(test_io::Closer(tx)), out, None, None))
            }
        }
    }

    /// Lists receivers in a short-lived worker (the core process never loads SoapySDR).
    pub fn discover(&self) -> Result<Discovery, ServiceError> {
        let (mut input, output, mut child, thread) = self.spawn()?;
        let _ = input.write_all(b"{\"op\":\"list\"}\n{\"op\":\"quit\"}\n");
        drop(input);
        let (tx, rx) = std::sync::mpsc::channel();
        let recordings = self.recordings.clone();
        std::thread::spawn(move || {
            let mut r = BufReader::new(output);
            let mut got = None;
            while let Some(Ok(line)) = read_line(&mut r) {
                match serde_json::from_slice::<WorkerEvent>(&line) {
                    Ok(ev) if validate(&ev, "", 0, recordings.as_deref()).is_ok() => if let WorkerEvent::Devices { soapy, devices, error } = ev { got = Some(Discovery { soapy, devices, error }); },
                    _ => { got = None; break; }
                }
            }
            let _ = tx.send(got);
        });
        let result = rx.recv_timeout(DISCOVER_TIMEOUT);
        if let Some(c) = child.as_mut() { finish(c); }
        if let Some(t) = thread { let _ = t.join(); }
        let found = match result {
            Ok(Some(d)) => d,
            Ok(None) => return Err(rejected("SDR_PROTOCOL", "the receiver process gave an invalid answer")),
            Err(_) => return Err(rejected("SDR_TIMEOUT", "finding receivers took longer than 10 seconds")),
        };
        self.lock()?.discovered = Some(found.devices.clone());
        Ok(found)
    }

    pub fn status(&self) -> Result<SdrStatus, ServiceError> { Ok(self.lock()?.status.clone()) }

    pub fn start(&self, params: StartParams, sink: Sink) -> Result<SdrStatus, ServiceError> {
        super::worker::check(&params).map_err(|m| rejected("SDR_INVALID", m))?;
        let kind: &'static str = match &params.source { SourceSpec::Device { .. } => "hardware", SourceSpec::Sim { .. } => "simulated" };
        // A session that already ended (receiver lost, worker error) is cleaned up first.
        let ended = { let mut i = self.lock()?; if i.session.is_some() && ["stopped", "lost", "error"].contains(&i.status.state.as_str()) { i.session.take() } else { None } };
        if let Some(s) = ended { shutdown(s); }
        let expected_label = {
            let inner = self.lock()?;
            if inner.session.is_some() { return Err(rejected("SDR_ALREADY_RUNNING", "stop the receiver first")); }
            match &params.source {
                SourceSpec::Device { index } => {
                    let found = inner.discovered.as_ref().and_then(|d| d.iter().find(|d| d.index == *index)).ok_or_else(|| rejected("SDR_NOT_DISCOVERED", "choose a receiver from the latest search"))?;
                    Some(found.label.clone())
                }
                SourceSpec::Sim { .. } => None,
            }
        };
        let (mut input, output, child, thread) = self.spawn()?;
        let request = serde_json::json!({ "op": "start", "params": start_json(&params) });
        input.write_all(format!("{request}\n").as_bytes()).map_err(|e| rejected("SDR_UNAVAILABLE", format!("could not talk to the receiver process: {}", e.kind())))?;
        let _ = input.flush();
        let mut inner = self.lock()?;
        let id = inner.next;
        inner.next += 1;
        inner.status = SdrStatus { state: "starting".into(), session: id, kind: Some(kind), rate_hz: Some(params.rate_hz), center_hz: Some(params.center_hz), gain_db: params.gain_db, ..SdrStatus::default() };
        let state = self.inner.clone();
        let (rate, recordings) = (params.rate_hz, self.recordings.clone());
        let reader = std::thread::spawn(move || pump(output, state, id, kind, rate, recordings, expected_label, sink));
        let mut threads = vec![reader];
        threads.extend(thread);
        inner.session = Some(Session { id, input, child, threads });
        Ok(inner.status.clone())
    }

    fn send(&self, req: serde_json::Value) -> Result<(), ServiceError> {
        let mut inner = self.lock()?;
        let s = inner.session.as_mut().ok_or_else(|| rejected("SDR_NOT_RUNNING", "the receiver is not running"))?;
        s.input.write_all(format!("{req}\n").as_bytes()).and_then(|_| s.input.flush()).map_err(|_| rejected("SDR_LOST", "the receiver process has ended"))
    }

    pub fn tune(&self, hz: f64) -> Result<(), ServiceError> {
        if !(hz.is_finite() && (100e3..=2.2e9).contains(&hz)) { return Err(rejected("SDR_INVALID", "frequency out of range")); }
        self.send(serde_json::json!({ "op": "tune", "hz": hz }))
    }
    pub fn gain(&self, db: Option<f64>) -> Result<(), ServiceError> {
        if db.is_some_and(|g| !(g.is_finite() && (0.0..=60.0).contains(&g))) { return Err(rejected("SDR_INVALID", "gain out of range")); }
        self.send(serde_json::json!({ "op": "gain", "db": db }))
    }
    pub fn demod(&self, mode: Mode, offset_hz: f64, deemphasis_us: f32) -> Result<(), ServiceError> {
        let rate = self.lock()?.status.rate_hz.unwrap_or(0) as f64;
        if !(offset_hz.is_finite() && offset_hz.abs() <= rate / 2.0) { return Err(rejected("SDR_INVALID", "the listening frequency must be inside the displayed span")); }
        if ![50.0, 75.0].contains(&deemphasis_us) { return Err(rejected("SDR_INVALID", "de-emphasis must be 50 or 75 µs")); }
        self.send(serde_json::json!({ "op": "demod", "mode": mode, "offsetHz": offset_hz, "deemphasisUs": deemphasis_us }))
    }

    /// Starts or stops a WAV recording of the demodulated audio. The core chooses the file
    /// (new, never overwriting) inside the app's recordings folder.
    pub fn record(&self, on: bool) -> Result<Option<String>, ServiceError> {
        if !on { self.send(serde_json::json!({ "op": "record", "path": null }))?; return Ok(None); }
        let dir = self.recordings.as_ref().ok_or_else(|| rejected("SDR_RECORDING", "no recordings folder"))?;
        let (mode, listen) = { let st = &self.lock()?.status; (st.mode, st.center_hz.unwrap_or(0.0) + st.offset_hz) };
        if mode == Mode::Off { return Err(rejected("SDR_RECORDING", "choose a demodulator first; recordings hold the audio you hear")); }
        std::fs::create_dir_all(dir).map_err(|e| rejected("SDR_RECORDING", format!("cannot create the recordings folder: {}", e.kind())))?;
        #[cfg(unix)]
        { use std::os::unix::fs::PermissionsExt; let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)); }
        let stamp: String = crate::util::now_rfc3339().chars().filter(|c| c.is_ascii_digit()).take(14).collect();
        let name = format!("squawk-{stamp}-{:.0}kHz.wav", listen / 1e3);
        self.send(serde_json::json!({ "op": "record", "path": dir.join(&name) }))?;
        Ok(Some(name))
    }

    /// Stops the session and waits for the worker to exit (killing it after 2 s).
    pub fn stop(&self) -> Result<SdrStatus, ServiceError> {
        let session = {
            let mut i = self.lock()?;
            if i.status.state == "starting" || i.status.state == "streaming" { i.status.state = "stopping".into(); }
            i.session.take()
        };
        if let Some(s) = session { shutdown(s); }
        let mut inner = self.lock()?;
        if inner.status.state == "stopping" { inner.status.state = "stopped".into(); }
        inner.status.live = false;
        Ok(inner.status.clone())
    }
}

impl Drop for SdrService {
    fn drop(&mut self) { if let Ok(mut i) = self.inner.lock() { if let Some(s) = i.session.take() { drop(i); shutdown(s); } } }
}

fn start_json(p: &StartParams) -> serde_json::Value {
    let source = match &p.source {
        SourceSpec::Device { index } => serde_json::json!({ "kind": "device", "index": index }),
        SourceSpec::Sim { faults } => serde_json::json!({ "kind": "sim", "faults": { "disconnectAfterMs": faults.disconnect_after_ms, "overflowEvery": faults.overflow_every, "stallDspMs": faults.stall_dsp_ms, "freezeAfterMs": faults.freeze_after_ms } }),
    };
    serde_json::json!({ "source": source, "rateHz": p.rate_hz, "centerHz": p.center_hz, "gainDb": p.gain_db, "ppm": p.ppm, "fps": p.fps })
}

fn finish(child: &mut Child) {
    let t = Instant::now();
    while t.elapsed() < STOP_GRACE { if let Ok(Some(_)) = child.try_wait() { return; } std::thread::sleep(Duration::from_millis(20)); }
    let _ = child.kill();
    let _ = child.wait();
}

fn shutdown(mut s: Session) {
    let _ = s.input.write_all(b"{\"op\":\"stop\"}\n{\"op\":\"quit\"}\n");
    let _ = s.input.flush();
    drop(s.input);
    if let Some(c) = s.child.as_mut() { finish(c); }
    for t in s.threads { let _ = t.join(); }
}

/// Reads one line of at most MAX_LINE bytes; `None` at end of input.
fn read_line(r: &mut impl BufRead) -> Option<std::io::Result<Vec<u8>>> {
    let mut buf = vec![];
    match r.by_ref().take(MAX_LINE as u64 + 1).read_until(b'\n', &mut buf) {
        Ok(0) => None,
        Ok(_) if buf.len() > MAX_LINE => Some(Err(std::io::Error::other("line too long"))),
        Ok(_) => { if buf.last() == Some(&b'\n') { buf.pop(); } Some(Ok(buf)) }
        Err(e) => Some(Err(e)),
    }
}

#[allow(clippy::too_many_arguments)]
fn pump(output: Box<dyn Read + Send>, state: Arc<Mutex<Inner>>, id: u64, kind: &'static str, rate: u32, recordings: Option<PathBuf>, expected_label: Option<String>, sink: Sink) {
    let mut r = BufReader::new(output);
    let mut first = true;
    let fail = |code: &str, message: String| {
        let mut inner = match state.lock() { Ok(i) => i, Err(_) => return };
        if inner.status.session != id { return; }
        inner.status.state = "error".into(); inner.status.live = false; inner.status.last_error = Some((code.into(), message.clone()));
        // An untrusted or mismatched worker is not left running.
        if let Some(c) = inner.session.as_mut().filter(|s| s.id == id).and_then(|s| s.child.as_mut()) { let _ = c.kill(); }
        let ev = WorkerEvent::Error { code: code.into(), message };
        drop(inner);
        sink(UiEvent { session: id, live: false, kind, event: ev });
    };
    loop {
        let line = match read_line(&mut r) {
            None => break,
            Some(Ok(l)) => l,
            Some(Err(_)) => { fail("SDR_PROTOCOL", "the receiver process sent an oversized message and was stopped".into()); break; }
        };
        if line.is_empty() { continue; }
        let ev = match serde_json::from_slice::<WorkerEvent>(&line) { Ok(e) => e, Err(_) => { fail("SDR_PROTOCOL", "the receiver process sent an unknown message and was stopped".into()); break; } };
        if first && !matches!(ev, WorkerEvent::Hello { .. }) { fail("SDR_PROTOCOL", "the receiver process did not identify itself".into()); break; }
        first = false;
        if let Err(why) = validate(&ev, kind, rate, recordings.as_deref()) { fail("SDR_PROTOCOL", format!("the receiver process sent an invalid message ({why}) and was stopped")); break; }
        if let (WorkerEvent::Status(s), Some(want)) = (&ev, expected_label.as_ref()) {
            if s.state == "streaming" && &s.label != want { fail("SDR_DEVICE_CHANGED", format!("a different receiver answered ({}); search again", s.label)); break; }
        }
        if matches!(ev, WorkerEvent::Hello { .. }) { continue; }
        let mut inner = match state.lock() { Ok(i) => i, Err(_) => break };
        if inner.status.session != id { break; }
        let ev = apply(&mut inner.status, ev, kind);
        let live = inner.status.live;
        drop(inner);
        sink(UiEvent { session: id, live, kind, event: ev });
    }
    // End of output: anything still "streaming" ended unexpectedly.
    if let Ok(mut inner) = state.lock() {
        if inner.status.session == id && (inner.status.state == "streaming" || inner.status.state == "starting") {
            inner.status.state = "error".into(); inner.status.live = false;
            inner.status.last_error = Some(("SDR_WORKER_EXITED".into(), "the receiver process ended unexpectedly".into()));
            drop(inner);
            sink(UiEvent { session: id, live: false, kind, event: WorkerEvent::Error { code: "SDR_WORKER_EXITED".into(), message: "the receiver process ended unexpectedly".into() } });
        }
    }
}

#[cfg(test)]
mod test_io {
    use std::io::{Read, Write};
    pub struct HoldOpen(pub std::sync::mpsc::Receiver<()>);
    impl Read for HoldOpen { fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> { let _ = self.0.recv(); Ok(0) } }
    pub struct Closer(#[allow(dead_code)] pub std::sync::mpsc::Sender<()>);
    impl Write for Closer { fn write(&mut self, b: &[u8]) -> std::io::Result<usize> { Ok(b.len()) } fn flush(&mut self) -> std::io::Result<()> { Ok(()) } }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sdr::engine::Faults;

    fn sim_params() -> StartParams { StartParams { source: SourceSpec::Sim { faults: Faults::default() }, rate_hz: 2_400_000, center_hz: 98.0e6, gain_db: None, ppm: 0.0, fps: 20 } }
    fn collect() -> (Sink, Arc<Mutex<Vec<UiEvent>>>) { let v = Arc::new(Mutex::new(vec![])); let c = v.clone(); (Arc::new(move |e| c.lock().unwrap().push(e)), v) }
    fn wait_for(svc: &SdrService, cond: impl Fn(&SdrStatus) -> bool) -> SdrStatus {
        let t = Instant::now();
        loop { let s = svc.status().unwrap(); if cond(&s) { return s; } assert!(t.elapsed() < Duration::from_secs(10), "timed out: {s:?}"); std::thread::sleep(Duration::from_millis(20)); }
    }

    #[test]
    fn simulated_session_through_the_worker_is_never_live_and_records_to_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let svc = SdrService::new(Ok(Launcher::InProcess), Some(dir.path().to_path_buf()));
        let (sink, events) = collect();
        svc.start(sim_params(), sink).unwrap();
        wait_for(&svc, |s| s.state == "streaming");
        assert_eq!(svc.record(true).unwrap_err().to_string(), "choose a demodulator first; recordings hold the audio you hear");
        svc.demod(Mode::Wfm, 300_000.0, 75.0).unwrap();
        wait_for(&svc, |s| s.mode == Mode::Wfm);
        let name = svc.record(true).unwrap().unwrap();
        assert!(name.starts_with("squawk-") && name.ends_with("-98300kHz.wav"), "{name}");
        wait_for(&svc, |s| s.stats.is_some() && s.recording.as_ref().is_some_and(|r| r.seconds > 0.5));
        svc.record(false).unwrap();
        let st = wait_for(&svc, |s| s.recording.as_ref().is_some_and(|r| r.state == "saved"));
        assert_eq!(st.recording.as_ref().unwrap().path, name, "the UI sees the file name only");
        assert!(dir.path().join(&name).exists());
        let t = Instant::now();
        let st = svc.stop().unwrap();
        assert!(t.elapsed() < Duration::from_secs(1), "stop took {:?}", t.elapsed());
        assert_eq!(st.state, "stopped");
        let ev = events.lock().unwrap();
        assert!(ev.iter().all(|e| !e.live && e.kind == "simulated"));
        assert!(ev.iter().any(|e| matches!(e.event, WorkerEvent::Spectrum { .. })) && ev.iter().any(|e| matches!(e.event, WorkerEvent::Audio { .. })));
    }

    #[test]
    fn hardware_sessions_need_a_receiver_from_the_latest_search() {
        let svc = SdrService::new(Ok(Launcher::InProcess), None);
        let (sink, _) = collect();
        let p = StartParams { source: SourceSpec::Device { index: 0 }, ..sim_params() };
        assert!(svc.start(p, sink.clone()).unwrap_err().to_string().contains("latest search"));
        let bad = StartParams { rate_hz: 2_048_000, ..sim_params() };
        assert!(svc.start(bad, sink).is_err());
    }

    fn scripted(lines: &[&str], params: StartParams) -> (SdrStatus, Vec<UiEvent>) { scripted_with(lines, params, false) }
    fn scripted_with(lines: &[&str], params: StartParams, hold: bool) -> (SdrStatus, Vec<UiEvent>) {
        let svc = SdrService::new(Ok(Launcher::Script { lines: lines.iter().map(|s| s.to_string()).collect(), hold }), Some(PathBuf::from("/rec")));
        if matches!(params.source, SourceSpec::Device { .. }) {
            svc.lock().unwrap().discovered = Some(vec![Device { index: 0, driver: "rtlsdr".into(), label: "RTLSDRBlog Blog V4".into(), manufacturer: None, product: None, tuner: None }]);
        }
        let (sink, events) = collect();
        svc.start(params, sink).unwrap();
        let st = if hold { wait_for(&svc, |s| s.stats.is_some() || s.state == "error") } else { wait_for(&svc, |s| s.state == "error" || s.state == "stopped") };
        let ev = events.lock().unwrap().clone();
        svc.stop().unwrap();
        (st, ev)
    }

    const HELLO: &str = r#"{"event":"hello","protocol":1}"#;
    fn status(kind: &str, label: &str) -> String { format!(r#"{{"event":"status","state":"streaming","kind":"{kind}","label":"{label}","rateHz":2400000,"centerHz":98000000.0,"gainDb":null,"gainRange":[0.0,49.6],"mode":"off","offsetHz":0.0}}"#) }
    fn stats(sps: f64) -> String { format!(r#"{{"event":"stats","samplesPerSec":{sps},"expectedPerSec":2400000.0,"totalSamples":9600000,"overflows":0,"droppedBuffers":0,"timeouts":0,"cpuPct":3.0,"frameMs":0.2,"queue":0,"pilotDb":null,"levelDbfs":-120.0}}"#) }
    fn hw() -> StartParams { StartParams { source: SourceSpec::Device { index: 0 }, ..sim_params() } }

    #[test]
    fn live_needs_hardware_and_samples_at_the_requested_rate() {
        let (st, ev) = scripted_with(&[HELLO, &status("hardware", "RTLSDRBlog Blog V4"), &stats(2_390_000.0)], hw(), true);
        assert!(st.live && ev.last().unwrap().live, "{st:?}");
        let (st, _) = scripted_with(&[HELLO, &status("hardware", "RTLSDRBlog Blog V4"), &stats(1_000_000.0)], hw(), true);
        assert!(!st.live, "samples well below the rate are not live");
        let (st, _) = scripted_with(&[HELLO, &status("simulated", "Simulated receiver"), &stats(2_400_000.0)], sim_params(), true);
        assert!(!st.live, "simulated is never live");
    }

    #[test]
    fn worker_output_that_does_not_match_the_session_stops_it() {
        let cases: Vec<(Vec<String>, StartParams, &str)> = vec![
            (vec![HELLO.into(), status("hardware", "Simulated receiver"), stats(2_400_000.0)], sim_params(), "SDR_PROTOCOL"),
            (vec![status("simulated", "x")], sim_params(), "SDR_PROTOCOL"),
            (vec![HELLO.into(), r#"{"event":"transmit","hz":1}"#.into()], sim_params(), "SDR_PROTOCOL"),
            (vec![HELLO.into(), r#"{"event":"spectrum","seq":1,"centerHz":98000000.0,"rateHz":2400000,"minDb":-90.0,"rangeDb":70.0,"bins":"AAAA"}"#.into()], sim_params(), "SDR_PROTOCOL"),
            (vec![HELLO.into(), r#"{"event":"recording","state":"saved","path":"/etc/passwd.wav","seconds":1.0,"bytes":44,"reason":null}"#.into()], sim_params(), "SDR_PROTOCOL"),
            (vec![HELLO.into(), status("hardware", "Some Other Dongle"), stats(2_400_000.0)], hw(), "SDR_DEVICE_CHANGED"),
            (vec![HELLO.into(), status("simulated", "Simulated receiver")], sim_params(), "SDR_WORKER_EXITED"),
        ];
        for (lines, params, code) in cases {
            let refs: Vec<&str> = lines.iter().map(|s| s.as_str()).collect();
            let (st, ev) = scripted(&refs, params);
            assert_eq!(st.state, "error", "{lines:?}");
            assert_eq!(st.last_error.as_ref().unwrap().0, code, "{lines:?}");
            assert!(!st.live && ev.iter().all(|e| !e.live));
        }
    }

    /// Records a simulated session through the real executable for the UI evidence
    /// (`SQUAWK_SDR_CAPTURE=<file>`; audio events are left out).
    #[test]
    #[ignore]
    fn integration_sdr_capture_simulated_session() {
        let exe = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/debug/squawk");
        assert!(exe.exists(), "build the app first: cargo build");
        let svc = SdrService::new(Ok(Launcher::Process { program: exe, args: vec![super::super::worker::FLAG.into()] }), None);
        let (sink, events) = collect();
        // SQUAWK_SDR_FAULT_DISCONNECT_MS simulates a receiver that disappears mid-session.
        let disconnect_after_ms = std::env::var("SQUAWK_SDR_FAULT_DISCONNECT_MS").ok().and_then(|v| v.parse().ok());
        svc.start(StartParams { source: SourceSpec::Sim { faults: Faults { disconnect_after_ms, ..Faults::default() } }, ..sim_params() }, sink).unwrap();
        svc.demod(Mode::Wfm, 300_000.0, 75.0).unwrap();
        std::thread::sleep(Duration::from_millis(3_500));
        svc.stop().unwrap();
        let ev = events.lock().unwrap();
        assert!(ev.iter().all(|e| !e.live));
        if let Ok(path) = std::env::var("SQUAWK_SDR_CAPTURE") {
            let lines: Vec<String> = ev.iter().filter(|e| !matches!(e.event, WorkerEvent::Audio { .. })).map(|e| serde_json::to_string(e).unwrap()).collect();
            std::fs::write(path, lines.join("\n")).unwrap();
        }
    }

    /// The real executable as the worker (run `cargo build` first). Simulated source only.
    #[test]
    #[ignore]
    fn integration_sdr_worker_process_runs_with_a_scrubbed_environment() {
        let exe = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/debug/squawk");
        assert!(exe.exists(), "build the app first: cargo build");
        let svc = SdrService::new(Ok(Launcher::Process { program: exe, args: vec![super::super::worker::FLAG.into()] }), None);
        let found = svc.discover().unwrap();
        assert!(found.devices.iter().all(|d| !d.label.contains("::")), "labels carry no serial");
        let (sink, events) = collect();
        svc.start(sim_params(), sink).unwrap();
        wait_for(&svc, |s| s.stats.is_some());
        let t = Instant::now();
        assert_eq!(svc.stop().unwrap().state, "stopped");
        assert!(t.elapsed() < Duration::from_secs(1));
        assert!(events.lock().unwrap().iter().any(|e| matches!(e.event, WorkerEvent::Spectrum { .. })));
    }
}
