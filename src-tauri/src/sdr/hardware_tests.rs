//! Physical receiver tests (Phase 4). Ignored by default; run with a receiver and an
//! antenna attached:
//!
//!     cargo build && cargo test --lib hardware_sdr -- --ignored --test-threads 1 --nocapture
//!
//! Receive only. Gain is set explicitly (or automatic); nothing else on the device is
//! changed (no bias-tee, no direct sampling, no EEPROM). Printed output never contains the
//! device serial number or station frequencies (they reveal where the receiver is); set
//! `SQUAWK_SDR_REPORT=<file>` to write full details to a local file instead.

use super::dsp::{Mode, RATES};
use super::engine::{run, Control, Event, SourceSpec, StartParams};
use super::service::{Launcher, SdrService, Sink, UiEvent, WorkerEvent};
use super::soapy::Soapy;
use base64::Engine as _;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const GAIN: Option<f64> = Some(40.0);
/// Minimum 19 kHz pilot prominence accepted as proof of FM demodulation (ADR-004).
const PILOT_MIN_DB: f32 = 15.0;

fn params(rate: u32, center: f64) -> StartParams { StartParams { source: SourceSpec::Device { index: 0 }, rate_hz: rate, center_hz: center, gain_db: GAIN, ppm: 0.0, fps: 20 } }

/// Runs one hardware session with a control script; returns events and the stop latency.
fn session(p: StartParams, script: Vec<(u64, Control)>) -> (Vec<(Duration, Event)>, Duration) {
    let (tx, rx) = mpsc::channel();
    let events = Arc::new(Mutex::new(vec![]));
    let ev = events.clone();
    let t0 = Instant::now();
    let h = std::thread::spawn(move || run(p, rx, |e| { ev.lock().unwrap().push((t0.elapsed(), e)); true }));
    for (at, c) in script {
        if let Some(w) = Duration::from_millis(at).checked_sub(t0.elapsed()) { std::thread::sleep(w); }
        let _ = tx.send(c);
    }
    let stop_at = Instant::now();
    let _ = tx.send(Control::Stop);
    h.join().unwrap();
    let stop = stop_at.elapsed();
    (Arc::try_unwrap(events).unwrap().into_inner().unwrap(), stop)
}

/// (samples/s, overflows, dropped, timeouts, cpu %, frame ms, pilot dB) per stats event.
type StatRow = (f64, u64, u64, u64, f32, f32, Option<f32>);
fn stats(ev: &[(Duration, Event)]) -> Vec<StatRow> {
    ev.iter().filter_map(|(_, e)| if let Event::Stats { samples_per_sec, overflows, dropped_buffers, timeouts, cpu_pct, frame_ms, pilot_db, .. } = e {
        Some((*samples_per_sec, *overflows, *dropped_buffers, *timeouts, *cpu_pct, *frame_ms, *pilot_db)) } else { None }).collect()
}

fn report(key: &str, value: serde_json::Value) {
    let Ok(path) = std::env::var("SQUAWK_SDR_REPORT") else { return };
    let mut all: serde_json::Value = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(serde_json::json!({}));
    all[key] = value;
    std::fs::write(&path, serde_json::to_string_pretty(&all).unwrap()).unwrap();
}

#[test]
#[ignore]
fn hardware_sdr_1_discover_without_exposing_the_serial() {
    let soapy = Soapy::load().expect("SoapySDR installed");
    let devices = soapy.enumerate().unwrap();
    assert!(!devices.is_empty(), "connect the receiver");
    for d in &devices {
        let serial = d.args.iter().find(|(k, _)| k == "serial").map(|(_, v)| v.clone()).unwrap_or_default();
        let shown = serde_json::to_string(d).unwrap();
        assert!(serial.is_empty() || !shown.contains(&serial), "serial must not be shown");
        println!("receiver {}: driver={} label={:?} tuner={:?}", d.index, d.driver, d.label, d.tuner);
    }
}

#[test]
#[ignore]
fn hardware_sdr_2_stream_is_stable_at_every_rate() {
    let mut rows = vec![];
    for rate in RATES {
        let t = Instant::now();
        // WFM demodulation runs for the whole session, so CPU covers spectrum + demodulator.
        let (ev, stop) = session(params(rate, 98.0e6), vec![(0, Control::Demod { mode: Mode::Wfm, offset_hz: rate as f64 / 8.0, deemphasis_us: 75.0 }), (8_500, Control::Gain(GAIN))]);
        let started = ev.iter().find_map(|(at, e)| matches!(e, Event::Status { state: "streaming", .. }).then_some(*at)).expect("streamed");
        assert!(ev.iter().take_while(|(_, e)| !matches!(e, Event::Status { state: "streaming", .. })).any(|(_, e)| matches!(e, Event::Status { state: "starting", .. })), "controls sent while opening report starting");
        let s = stats(&ev);
        assert!(!ev.iter().any(|(_, e)| matches!(e, Event::Error { .. })), "{:?}", ev.iter().filter(|(_, e)| matches!(e, Event::Error { .. })).collect::<Vec<_>>());
        let steady = &s[2..]; // the first seconds include opening the device
        // Delivered rate from the running total over the steady span. Samples arrive in USB
        // buffers of 131 072, so the measurement is good to about one buffer over the span.
        let totals: Vec<(Duration, u64)> = ev.iter().filter_map(|(at, e)| if let Event::Stats { total_samples, .. } = e { Some((*at, *total_samples)) } else { None }).collect();
        let ((ta, sa), (tb, sb)) = (totals[2], totals[totals.len() - 1]);
        let span = (tb - ta).as_secs_f64();
        let mean = (sb - sa) as f64 / span;
        let tolerance = 0.005 + 131_072.0 / rate as f64 / span;
        let (ovf, drop, tmo) = s.last().map(|r| (r.1, r.2, r.3)).unwrap();
        let cpu = steady.iter().map(|r| r.4).sum::<f32>() / steady.len() as f32;
        let frame = steady.iter().map(|r| r.5).fold(0f32, f32::max);
        println!("rate {:.2} MS/s: open {:>4} ms, delivered {:.4} MS/s ({:+.3} %, ±{:.1} % measurable), min 3-s window {:.3} MS/s, overflows {ovf}, dropped {drop}, timeouts {tmo}, worker CPU {cpu:.1} % (spectrum + WFM), max frame {frame:.2} ms, stop {} ms, total {:.1} s",
            rate as f64 / 1e6, started.as_millis(), mean / 1e6, 100.0 * (mean - rate as f64) / rate as f64, 100.0 * tolerance, steady.iter().map(|r| r.0).fold(f64::MAX, f64::min) / 1e6, stop.as_millis(), t.elapsed().as_secs_f64());
        rows.push(serde_json::json!({ "rate": rate, "openMs": started.as_millis() as u64, "meanSps": mean, "toleranceFraction": tolerance, "minWindowSps": steady.iter().map(|r| r.0).fold(f64::MAX, f64::min), "overflows": ovf, "dropped": drop, "timeouts": tmo, "cpuPct": cpu, "maxFrameMs": frame, "stopMs": stop.as_millis() as u64 }));
        assert!((mean - rate as f64).abs() / (rate as f64) < tolerance, "delivered rate within {:.1} %: {mean}", tolerance * 100.0);
        assert!(steady.iter().all(|r| r.0 >= 0.9 * rate as f64), "every 3-s window stays above the LIVE threshold: {:?}", steady.iter().map(|r| r.0).collect::<Vec<_>>());
        assert_eq!((drop, tmo), (0, 0), "no dropped buffers or timeouts");
        assert!(ovf <= 1, "at most one overflow (device start-up)");
        assert!(stop < Duration::from_secs(1), "stop {stop:?}");
    }
    report("rates", serde_json::Value::Array(rows));
}

/// Scans the FM broadcast band, demodulates the strongest stations, and checks the 19 kHz
/// stereo pilot: an objective sign that the FM demodulator recovers the real multiplex.
/// Also estimates the receiver's frequency error from the FM discriminator's DC.
#[test]
#[ignore]
fn hardware_sdr_3_fm_broadcast_pilot_and_frequency_error() {
    let rate = 2_400_000u32;
    let mut candidates: Vec<(f64, f32)> = vec![];
    for k in 0..8 {
        let center = 89.2e6 + k as f64 * 2.4e6;
        let (ev, _) = session(params(rate, center), vec![(1_500, Control::Stop)]);
        let frames: Vec<Vec<f32>> = ev.iter().filter_map(|(at, e)| match e {
            Event::Spectrum { min_db, range_db, bins, .. } if *at > Duration::from_millis(700) =>
                Some(base64::engine::general_purpose::STANDARD.decode(bins).unwrap().iter().map(|v| min_db + *v as f32 / 255.0 * range_db).collect()),
            _ => None,
        }).collect();
        assert!(!frames.is_empty());
        let n = frames[0].len();
        let avg: Vec<f32> = (0..n).map(|i| frames.iter().map(|f| f[i]).sum::<f32>() / frames.len() as f32).collect();
        let mut sorted = avg.clone();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let floor = sorted[n / 2];
        for ch in 0..24 {
            let f = (center / 1e5).round() * 1e5 - 1.1e6 + ch as f64 * 1e5;
            let off = f - center;
            if off.abs() < 150e3 || off.abs() > 1.05e6 || !(87.9e6..=107.9e6).contains(&f) { continue; }
            let bin = |hz: f64| (((hz - center) / rate as f64 + 0.5) * n as f64) as usize;
            let peak = avg[bin(f - 40e3)..bin(f + 40e3)].iter().cloned().fold(f32::MIN, f32::max);
            candidates.push((f, peak - floor));
        }
    }
    candidates.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
    candidates.dedup_by(|a, b| (a.0 - b.0).abs() < 150e3);
    let strongest: Vec<(f64, f32)> = candidates.iter().take(3).cloned().collect();
    assert!(strongest.first().is_some_and(|c| c.1 > 20.0), "no FM station 20 dB above the floor: is the antenna connected?");
    let mut results = vec![];
    for (f, snr) in &strongest {
        let offset = rate as f64 / 8.0;
        let (ev, _) = session(params(rate, f - offset), vec![(0, Control::Demod { mode: Mode::Wfm, offset_hz: offset, deemphasis_us: 75.0 }), (4_200, Control::Stop)]);
        let pilot = stats(&ev).iter().filter_map(|r| r.6).fold(f32::MIN, f32::max);
        // Discriminator DC: audio mean × 75 kHz = carrier offset from the tuned frequency.
        let audio: Vec<f32> = ev.iter().filter(|(at, _)| *at > Duration::from_millis(1_000)).filter_map(|(_, e)| if let Event::Audio { pcm, .. } = e {
            Some(base64::engine::general_purpose::STANDARD.decode(pcm).unwrap().chunks(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 30_000.0).collect::<Vec<_>>()) } else { None }).flatten().collect();
        let err_hz = audio.iter().map(|v| *v as f64).sum::<f64>() / audio.len().max(1) as f64 * 75_000.0;
        results.push((*f, *snr, pilot, err_hz));
    }
    for (i, (_, snr, pilot, err)) in results.iter().enumerate() {
        println!("FM station #{} (frequency withheld): {snr:.1} dB above the floor, 19 kHz pilot {pilot:.1} dB, apparent carrier offset {err:+.0} Hz ({:+.2} ppm)", i + 1, err / 98e6 * 1e6);
    }
    report("fm", serde_json::json!(results.iter().map(|(f, s, p, e)| serde_json::json!({ "hz": f, "snrDb": s, "pilotDb": p, "carrierOffsetHz": e })).collect::<Vec<_>>()));
    let best = results.iter().map(|r| r.2).fold(f32::MIN, f32::max);
    assert!(best >= PILOT_MIN_DB, "stereo pilot {best:.1} dB");
    // Broadcast carriers are accurate to well under 2 kHz; anything larger is a receiver fault.
    let median_err = { let mut e: Vec<f64> = results.iter().map(|r| r.3).collect(); e.sort_by(|a, b| a.partial_cmp(b).unwrap()); e[e.len() / 2] };
    assert!(median_err.abs() < 2_000.0, "frequency error {median_err:.0} Hz");
}

#[test]
#[ignore]
fn hardware_sdr_4_stop_and_reopen_repeatedly() {
    let mut opens = vec![];
    let mut stops = vec![];
    for _ in 0..5 {
        let (ev, stop) = session(params(2_400_000, 98.0e6), vec![(1_200, Control::Gain(None))]);
        let open = ev.iter().find_map(|(at, e)| matches!(e, Event::Status { state: "streaming", .. }).then_some(*at)).expect("reopened");
        assert!(ev.iter().any(|(_, e)| matches!(e, Event::Spectrum { .. })));
        assert!(matches!(ev.last(), Some((_, Event::Status { state: "stopped", .. }))));
        opens.push(open.as_millis() as u64);
        stops.push(stop.as_millis() as u64);
    }
    println!("5 cycles: open ms {opens:?}, stop ms {stops:?}");
    report("reopen", serde_json::json!({ "openMs": opens, "stopMs": stops }));
    assert!(stops.iter().all(|s| *s < 1_000));
}

/// The whole path the app uses: the real executable as a worker process, the core's
/// validation, and LIVE decided by the core. Writes the events to `SQUAWK_SDR_CAPTURE`
/// (without audio) so the UI evidence can replay real frames.
#[test]
#[ignore]
fn hardware_sdr_5_live_through_the_worker_process() {
    let exe = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/debug/squawk");
    assert!(exe.exists(), "cargo build first");
    let dir = tempfile::tempdir().unwrap();
    let svc = SdrService::new(Ok(Launcher::Process { program: exe, args: vec![super::worker::FLAG.into()] }), Some(dir.path().to_path_buf()));
    let found = svc.discover().unwrap();
    assert!(!found.devices.is_empty(), "connect the receiver");
    let events: Arc<Mutex<Vec<UiEvent>>> = Arc::new(Mutex::new(vec![]));
    let e2 = events.clone();
    let sink: Sink = Arc::new(move |e| e2.lock().unwrap().push(e));
    let listen = std::env::var("SQUAWK_SDR_LISTEN_HZ").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(98.1e6);
    let t = Instant::now();
    svc.start(StartParams { center_hz: listen - 300e3, ..params(2_400_000, 0.0) }, sink).unwrap();
    svc.demod(Mode::Wfm, 300e3, 75.0).unwrap();
    let wait = |cond: &dyn Fn(&super::service::SdrStatus) -> bool| { let t = Instant::now(); loop { let s = svc.status().unwrap(); if cond(&s) { return s; } assert!(t.elapsed() < Duration::from_secs(10), "{s:?}"); std::thread::sleep(Duration::from_millis(20)); } };
    let live = wait(&|s| s.live);
    let to_live = t.elapsed();
    assert_eq!(live.kind, Some("hardware"));
    svc.record(true).unwrap();
    std::thread::sleep(Duration::from_millis(2_500));
    svc.record(false).unwrap();
    let saved = wait(&|s| s.recording.as_ref().is_some_and(|r| r.state == "saved"));
    let rec = saved.recording.unwrap();
    let wav = std::fs::read(dir.path().join(&rec.path)).unwrap();
    assert_eq!(&wav[..4], b"RIFF");
    std::thread::sleep(Duration::from_millis(1_000));
    let t = Instant::now();
    let stopped = svc.stop().unwrap();
    let stop = t.elapsed();
    assert_eq!(stopped.state, "stopped");
    assert!(!stopped.live);
    let ev = events.lock().unwrap();
    let live_events = ev.iter().filter(|e| e.live).count();
    println!("worker process: LIVE after {} ms, {} events ({} marked live), recording {:.1} s / {} bytes (not kept), stop {} ms",
        to_live.as_millis(), ev.len(), live_events, rec.seconds, wav.len(), stop.as_millis());
    if let Ok(path) = std::env::var("SQUAWK_SDR_CAPTURE") {
        let lines: Vec<String> = ev.iter().filter(|e| !matches!(e.event, WorkerEvent::Audio { .. })).map(|e| serde_json::to_string(e).unwrap()).collect();
        std::fs::write(path, lines.join("\n")).unwrap();
    }
    assert!(stop < Duration::from_secs(2));
}

/// Physical unplug (needs a person): streams and records through the worker process, then
/// waits up to 25 minutes for the receiver to be unplugged. Checks that the loss is
/// reported, LIVE goes away, the recording is finalised, and stopping still works.
#[test]
#[ignore]
fn hardware_sdr_6_unplug_is_reported_and_nothing_hangs() {
    let exe = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/debug/squawk");
    let dir = tempfile::tempdir().unwrap();
    let svc = SdrService::new(Ok(Launcher::Process { program: exe, args: vec![super::worker::FLAG.into()] }), Some(dir.path().to_path_buf()));
    assert!(!svc.discover().unwrap().devices.is_empty(), "connect the receiver");
    let events: Arc<Mutex<Vec<(Instant, UiEvent)>>> = Arc::new(Mutex::new(vec![]));
    let e2 = events.clone();
    // A timestamped trail of every non-audio event, written as it happens (kept even if the test fails).
    let trail = std::env::var("SQUAWK_SDR_TRAIL").ok().map(|p| Arc::new(Mutex::new(std::fs::File::create(p).unwrap())));
    let t0 = Instant::now();
    let sink: Sink = Arc::new(move |e| {
        if let (Some(f), false) = (&trail, matches!(e.event, WorkerEvent::Audio { .. } | WorkerEvent::Spectrum { .. })) {
            use std::io::Write;
            let _ = writeln!(f.lock().unwrap(), "{:>7} ms {}", t0.elapsed().as_millis(), serde_json::to_string(&e).unwrap());
        }
        e2.lock().unwrap().push((Instant::now(), e));
    });
    svc.start(params(2_400_000, 97.7e6), sink).unwrap();
    svc.demod(Mode::Wfm, 300e3, 75.0).unwrap();
    let t = Instant::now();
    while !svc.status().unwrap().live { assert!(t.elapsed() < Duration::from_secs(10)); std::thread::sleep(Duration::from_millis(20)); }
    svc.record(true).unwrap();
    if let Ok(marker) = std::env::var("SQUAWK_SDR_READY_FILE") { std::fs::write(marker, "streaming").unwrap(); }
    println!("STREAMING: unplug the receiver now");
    let t = Instant::now();
    let ended = loop {
        let s = svc.status().unwrap();
        if ["lost", "error"].contains(&s.state.as_str()) { break s; }
        assert!(t.elapsed() < Duration::from_secs(1_500), "no loss reported within 25 minutes");
        std::thread::sleep(Duration::from_millis(20));
    };
    let ev = events.lock().unwrap();
    let last_frame = ev.iter().filter(|(_, e)| matches!(e.event, WorkerEvent::Spectrum { .. })).map(|(at, _)| *at).next_back().unwrap();
    let lost_at = ev.iter().find(|(_, e)| matches!(&e.event, WorkerEvent::Error { code, .. } if code == "SDR_LOST" || code == "SDR_WORKER_EXITED")).map(|(at, e)| (*at, e.event.clone()));
    let saved = ev.iter().find_map(|(_, e)| if let WorkerEvent::Recording(r) = &e.event { (r.state == "saved").then(|| r.clone()) } else { None });
    drop(ev);
    let stop_t = Instant::now();
    let stopped = svc.stop().unwrap();
    let stop = stop_t.elapsed();
    let (lost_at, lost_ev) = lost_at.expect("a loss event");
    println!("unplug: state {} ({:?}); loss reported {} ms after the last spectrum frame; live {}; recording saved: {}; stop {} ms",
        ended.state, lost_ev, lost_at.duration_since(last_frame).as_millis(), ended.live, saved.as_ref().map(|r| format!("{:.1} s ({})", r.seconds, r.reason.clone().unwrap_or_default())).unwrap_or("no".into()), stop.as_millis());
    report("unplug", serde_json::json!({ "state": ended.state, "event": lost_ev, "reportedAfterLastFrameMs": lost_at.duration_since(last_frame).as_millis() as u64, "recordingSaved": saved.is_some(), "stopMs": stop.as_millis() as u64 }));
    assert!(!ended.live && !stopped.live);
    assert!(saved.is_some(), "recording finalised");
    assert!(lost_at.duration_since(last_frame) < Duration::from_secs(4));
    assert!(stop < Duration::from_secs(3));
}
