//! The SDR worker: the same executable started as `squawk --squawk-sdr-worker`, so the
//! native SoapySDR/librtlsdr code never runs inside the app's core process. The core is
//! the only client. Protocol: one JSON request per line on stdin, one JSON event per line
//! on stdout. End of stdin stops any session and exits.
//!
//! Requests: `list`, `start {params}`, `tune {hz}`, `gain {db|null}`,
//! `demod {mode, offsetHz, deemphasisUs}`, `record {path|null}`, `stop`, `quit`.
//! Events: `hello`, `devices`, and the engine's `status`, `spectrum`, `audio`, `stats`,
//! `recording`, `error`.

use super::dsp::Mode;
use super::engine::{self, Control, Event, StartParams};
use super::soapy::{DeviceInfo, Soapy};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, Write};
use std::sync::mpsc;

pub const FLAG: &str = "--squawk-sdr-worker";
pub const PROTOCOL: u32 = 1;
const MAX_LINE: usize = 16 * 1024;

#[derive(Debug, Deserialize)]
// Unit-like requests are empty struct variants so that extra fields are refused too.
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Request {
    List {},
    Start { params: StartParams },
    Tune { hz: f64 },
    Gain { db: Option<f64> },
    Demod { mode: Mode, offset_hz: f64, deemphasis_us: f32 },
    Record { path: Option<std::path::PathBuf> },
    Stop {},
    Quit {},
}

#[derive(Debug, Serialize)]
#[serde(tag = "event", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Hello {
    Hello { protocol: u32 },
    Devices { soapy: bool, devices: Vec<DeviceInfo>, error: Option<String> },
}

enum Out { Line(String) }

fn line<T: Serialize>(v: &T) -> Out { Out::Line(serde_json::to_string(v).unwrap_or_else(|_| r#"{"event":"error","code":"SDR_INTERNAL","message":"unserialisable event"}"#.into())) }

fn devices() -> Hello {
    match Soapy::load() {
        Err(e) => Hello::Devices { soapy: false, devices: vec![], error: Some(e.to_string()) },
        Ok(s) => match s.enumerate() {
            Ok(devices) => Hello::Devices { soapy: true, devices, error: None },
            Err(e) => Hello::Devices { soapy: true, devices: vec![], error: Some(e.to_string()) },
        },
    }
}

struct Running { controls: mpsc::Sender<Control>, thread: std::thread::JoinHandle<()> }
impl Running {
    fn stop(self) { let _ = self.controls.send(Control::Stop); let _ = self.thread.join(); }
}

/// Serves requests until `quit` or end of input. Returns the process exit code.
pub fn serve(input: impl BufRead, output: impl Write + Send + 'static) -> i32 {
    let (out_tx, out_rx) = mpsc::channel::<Out>();
    // One writer thread owns stdout, so session events and replies never interleave mid-line.
    let writer = std::thread::spawn(move || {
        let mut output = output;
        for Out::Line(l) in out_rx {
            if output.write_all(l.as_bytes()).and_then(|_| output.write_all(b"\n")).and_then(|_| output.flush()).is_err() { break; }
        }
    });
    let _ = out_tx.send(line(&Hello::Hello { protocol: PROTOCOL }));
    let mut session: Option<Running> = None;
    let error = |code: &'static str, message: String| line(&Event::Error { code, message });
    for raw in input.split(b'\n') {
        let Ok(raw) = raw else { break };
        if raw.len() > MAX_LINE { let _ = out_tx.send(error("SDR_PROTOCOL", "request too long".into())); continue; }
        let text = String::from_utf8_lossy(&raw);
        if text.trim().is_empty() { continue; }
        // A finished session (receiver lost, error) leaves its thread to be collected.
        if session.as_ref().is_some_and(|s| s.thread.is_finished()) { if let Some(s) = session.take() { s.stop(); } }
        let req: Request = match serde_json::from_str(&text) { Ok(r) => r, Err(e) => { let _ = out_tx.send(error("SDR_PROTOCOL", format!("bad request: {e}"))); continue; } };
        let send = |c: Control, session: &Option<Running>| match session {
            Some(s) => { let _ = s.controls.send(c); }
            None => { let _ = out_tx.send(error("SDR_NOT_RUNNING", "the receiver is not running".into())); }
        };
        match req {
            Request::List {} => { let _ = out_tx.send(line(&devices())); }
            Request::Start { params } => {
                if session.is_some() { let _ = out_tx.send(error("SDR_ALREADY_RUNNING", "stop the receiver first".into())); continue; }
                if let Err(m) = check(&params) { let _ = out_tx.send(error("SDR_INVALID", m)); continue; }
                let (tx, rx) = mpsc::channel();
                let events = out_tx.clone();
                let thread = std::thread::spawn(move || engine::run(params, rx, move |e| events.send(line(&e)).is_ok()));
                session = Some(Running { controls: tx, thread });
            }
            Request::Tune { hz } => if hz.is_finite() && (100e3..=2.2e9).contains(&hz) { send(Control::Tune(hz), &session) } else { let _ = out_tx.send(error("SDR_INVALID", "frequency out of range".into())); },
            Request::Gain { db } => if db.is_none_or(|g| g.is_finite() && (0.0..=60.0).contains(&g)) { send(Control::Gain(db), &session) } else { let _ = out_tx.send(error("SDR_INVALID", "gain out of range".into())); },
            Request::Demod { mode, offset_hz, deemphasis_us } => if offset_hz.is_finite() && offset_hz.abs() <= 1.2e6 && [50.0, 75.0].contains(&deemphasis_us) {
                send(Control::Demod { mode, offset_hz, deemphasis_us }, &session)
            } else { let _ = out_tx.send(error("SDR_INVALID", "bad demodulator settings".into())); },
            Request::Record { path } => match &path {
                Some(p) if !(p.is_absolute() && p.extension().is_some_and(|x| x == "wav")) => { let _ = out_tx.send(error("SDR_INVALID", "recordings must be .wav files".into())); }
                _ => send(Control::Record(path), &session),
            },
            // Stopping is idempotent: after a lost receiver the session has already ended.
            Request::Stop {} => if let Some(s) = session.take() { s.stop() },
            Request::Quit {} => break,
        }
    }
    if let Some(s) = session.take() { s.stop(); }
    drop(out_tx);
    let _ = writer.join();
    0
}

/// Start parameters the engine accepts (the core checks the same before sending).
pub fn check(p: &StartParams) -> Result<(), String> {
    if !super::dsp::RATES.contains(&p.rate_hz) { return Err(format!("sample rate must be one of {:?}", super::dsp::RATES)); }
    if !(p.center_hz.is_finite() && (100e3..=2.2e9).contains(&p.center_hz)) { return Err("frequency out of range".into()); }
    if p.gain_db.is_some_and(|g| !(g.is_finite() && (0.0..=60.0).contains(&g))) { return Err("gain out of range".into()); }
    if !(p.ppm.is_finite() && p.ppm.abs() <= 200.0) { return Err("frequency correction must be within ±200 ppm".into()); }
    if !(1..=30).contains(&p.fps) { return Err("frame rate must be 1–30".into()); }
    Ok(())
}

/// Entry point for `squawk --squawk-sdr-worker`.
pub fn main() -> i32 {
    let stdin = std::io::stdin();
    serve(stdin.lock(), std::io::stdout())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, Read};
    use std::time::{Duration, Instant};

    /// Runs the worker in-process over OS pipes and returns its output lines.
    fn run_script(script: &[(u64, &str)]) -> Vec<serde_json::Value> {
        let (req_r, mut req_w) = std::io::pipe().unwrap();
        let (mut resp_r, resp_w) = std::io::pipe().unwrap();
        let worker = std::thread::spawn(move || serve(BufReader::new(req_r), resp_w));
        // Read concurrently, like the core does: an unread pipe fills and blocks the worker.
        let reader = std::thread::spawn(move || { let mut text = String::new(); resp_r.read_to_string(&mut text).unwrap(); text });
        let start = Instant::now();
        for (at, l) in script {
            if let Some(w) = Duration::from_millis(*at).checked_sub(start.elapsed()) { std::thread::sleep(w); }
            req_w.write_all(l.as_bytes()).unwrap();
            req_w.write_all(b"\n").unwrap();
        }
        drop(req_w);
        assert_eq!(worker.join().unwrap(), 0);
        let text = reader.join().unwrap();
        text.lines().map(|l| serde_json::from_str(l).expect("every line is JSON")).collect()
    }

    #[test]
    fn worker_streams_a_simulated_session_and_exits_on_end_of_input() {
        let out = run_script(&[
            (0, r#"{"op":"start","params":{"source":{"kind":"sim"},"rateHz":1920000,"centerHz":146400000}}"#),
            (100, r#"{"op":"demod","mode":"nfm","offsetHz":120000,"deemphasisUs":75}"#),
            (1300, r#"{"op":"stop"}"#),
        ]);
        assert_eq!(out[0]["event"], "hello");
        assert_eq!(out[0]["protocol"], PROTOCOL);
        let kinds: Vec<&str> = out.iter().map(|v| v["event"].as_str().unwrap()).collect();
        for k in ["status", "spectrum", "audio", "stats"] { assert!(kinds.contains(&k), "{k} in {kinds:?}"); }
        assert!(out.iter().all(|v| v["event"] != "status" || v["kind"] == "simulated"));
        let last = out.iter().rev().find(|v| v["event"] == "status").unwrap();
        assert_eq!(last["state"], "stopped");
    }

    #[test]
    fn worker_refuses_unknown_or_out_of_range_requests() {
        let out = run_script(&[
            (0, r#"{"op":"transmit","hz":146520000}"#),
            (0, r#"{"op":"start","params":{"source":{"kind":"sim"},"rateHz":2048000,"centerHz":98000000}}"#),
            (0, r#"{"op":"start","params":{"source":{"kind":"sim"},"rateHz":2400000,"centerHz":98000000,"gainDb":99}}"#),
            (0, r#"{"op":"tune","hz":98000000}"#),
            (0, r#"{"op":"record","path":"relative.wav"}"#),
            (0, r#"{"op":"list","extra":1}"#),
            (0, "not json"),
        ]);
        let codes: Vec<&str> = out.iter().filter(|v| v["event"] == "error").map(|v| v["code"].as_str().unwrap()).collect();
        assert_eq!(codes, ["SDR_PROTOCOL", "SDR_INVALID", "SDR_INVALID", "SDR_NOT_RUNNING", "SDR_INVALID", "SDR_PROTOCOL", "SDR_PROTOCOL"]);
        assert!(!out.iter().any(|v| v["event"] == "spectrum"));
    }

    #[test]
    fn a_second_start_is_refused_while_running() {
        let start = r#"{"op":"start","params":{"source":{"kind":"sim"},"rateHz":2400000,"centerHz":98000000}}"#;
        let out = run_script(&[(0, start), (200, start), (400, r#"{"op":"quit"}"#)]);
        assert!(out.iter().any(|v| v["code"] == "SDR_ALREADY_RUNNING"));
    }
}
