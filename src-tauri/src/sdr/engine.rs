//! The receive pipeline: a reader thread owns the receiver and only reads samples; the
//! DSP loop turns them into spectrum frames, audio and statistics. The reader never waits
//! for the app: samples go through a bounded queue, and when the DSP or the app falls
//! behind, whole buffers are dropped and counted (so the device itself never overflows
//! because of the UI).

use super::dsp::{quantise, Demod, Mode, Spectrum, AUDIO_RATE};
use super::sim::SimSource;
use super::soapy::{ReadOutcome, Soapy};
use base64::Engine as _;
use rustfft::num_complex::Complex32;
use serde::Serialize;
use std::io::{Seek, SeekFrom, Write};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::time::{Duration, Instant};

pub const BUF: usize = 16_384;
/// No samples for this long after the receiver opened means it is gone.
const STALL: Duration = Duration::from_secs(3);
const QUEUE: usize = 48;
const SPECTRUM_BINS: usize = 1024;
/// Recording cap: 2 hours of 16-bit mono 48 kHz audio (~690 MB).
pub const MAX_RECORDING_SECONDS: u64 = 2 * 3600;

#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SourceSpec { Device { index: usize }, Sim { #[serde(default)] faults: Faults } }

#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Faults { #[serde(default)] pub disconnect_after_ms: Option<u64>, #[serde(default)] pub overflow_every: Option<u32>, #[serde(default)] pub stall_dsp_ms: Option<u64>,
    /// The reader stops delivering and does not return for 30 s (a driver stuck in a read).
    #[serde(default)] pub freeze_after_ms: Option<u64> }

#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartParams { pub source: SourceSpec, pub rate_hz: u32, pub center_hz: f64, #[serde(default)] pub gain_db: Option<f64>, #[serde(default)] pub ppm: f64, #[serde(default = "default_fps")] pub fps: u32 }
fn default_fps() -> u32 { 20 }

#[derive(Debug, Clone)]
pub enum Control { Tune(f64), Gain(Option<f64>), Demod { mode: Mode, offset_hz: f64, deemphasis_us: f32 }, Record(Option<std::path::PathBuf>), Stop }

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum Event {
    #[serde(rename_all = "camelCase")]
    Status { state: &'static str, kind: &'static str, label: String, rate_hz: u32, center_hz: f64, gain_db: Option<f64>, gain_range: Option<(f64, f64)>, mode: Mode, offset_hz: f64 },
    #[serde(rename_all = "camelCase")]
    Spectrum { seq: u64, center_hz: f64, rate_hz: u32, min_db: f32, range_db: f32, bins: String },
    #[serde(rename_all = "camelCase")]
    Audio { seq: u64, rate: u32, pcm: String, level_dbfs: f32 },
    #[serde(rename_all = "camelCase")]
    /// `samples_per_sec` is measured over the last ≤ 3 s since the device opened (receivers
    /// deliver samples in USB-sized chunks, so 1-second windows are noisy at low rates).
    Stats { samples_per_sec: f64, expected_per_sec: f64, total_samples: u64, overflows: u64, dropped_buffers: u64, timeouts: u64, cpu_pct: f32, frame_ms: f32, queue: usize, pilot_db: Option<f32>, level_dbfs: f32 },
    #[serde(rename_all = "camelCase")]
    Recording { state: &'static str, path: String, seconds: f64, bytes: u64, reason: Option<String> },
    #[serde(rename_all = "camelCase")]
    Error { code: &'static str, message: String },
}

enum FromReader { Samples(Vec<Complex32>), Lost(String), Started { label: String, gain_range: Option<(f64, f64)> }, Failed(&'static str, String) }

#[derive(Default)]
struct Counters { samples: u64, overflows: u64, dropped: u64, timeouts: u64, queued: usize }

/// CPU time used by this (worker) process, for the CPU % statistic.
#[cfg(unix)]
fn cpu_seconds() -> f64 {
    let mut ru: libc::rusage = unsafe { std::mem::zeroed() };
    unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut ru) };
    ru.ru_utime.tv_sec as f64 + ru.ru_utime.tv_usec as f64 / 1e6 + ru.ru_stime.tv_sec as f64 + ru.ru_stime.tv_usec as f64 / 1e6
}
#[cfg(not(unix))]
fn cpu_seconds() -> f64 { 0.0 }

/// Reader thread for either a real receiver or the simulator.
fn reader(params: StartParams, ctl: Receiver<Control>, out: SyncSender<FromReader>, counters: std::sync::Arc<std::sync::Mutex<Counters>>) {
    let push = |buf: Vec<Complex32>| -> bool {
        match out.try_send(FromReader::Samples(buf)) {
            Ok(()) => { counters.lock().unwrap().queued += 1; true }
            Err(TrySendError::Full(_)) => { counters.lock().unwrap().dropped += 1; true }
            Err(TrySendError::Disconnected(_)) => false,
        }
    };
    match params.source {
        SourceSpec::Device { index } => {
            let soapy = match Soapy::load() { Ok(s) => s, Err(e) => { let _ = out.send(FromReader::Failed("SDR_NOT_INSTALLED", e.to_string())); return; } };
            let devices = match soapy.enumerate() { Ok(d) => d, Err(e) => { let _ = out.send(FromReader::Failed("SDR_ERROR", e.to_string())); return; } };
            let Some(dev) = devices.into_iter().find(|d| d.index == index) else { let _ = out.send(FromReader::Failed("SDR_NOT_FOUND", "the receiver is no longer connected; find receivers again".into())); return; };
            let mut rx = match soapy.open(&dev) { Ok(r) => r, Err(e) => { let _ = out.send(FromReader::Failed("SDR_BUSY", format!("{e} (is another program using it?)"))); return; } };
            let setup = rx.set_sample_rate(params.rate_hz as f64).and_then(|_| rx.set_frequency(params.center_hz)).and_then(|_| rx.set_gain(params.gain_db))
                .and_then(|_| if params.ppm != 0.0 { rx.set_ppm(params.ppm) } else { Ok(()) }).and_then(|_| rx.start());
            if let Err(e) = setup { let _ = out.send(FromReader::Failed("SDR_SETTING", e.to_string())); return; }
            let _ = out.send(FromReader::Started { label: dev.label.clone(), gain_range: rx.gain_range().ok() });
            let mut consecutive_timeouts = 0;
            loop {
                match ctl.try_recv() {
                    Ok(Control::Stop) | Err(mpsc::TryRecvError::Disconnected) => return,
                    Ok(Control::Tune(hz)) => { if let Err(e) = rx.set_frequency(hz) { let _ = out.send(FromReader::Failed("SDR_SETTING", e.to_string())); } }
                    Ok(Control::Gain(g)) => { if let Err(e) = rx.set_gain(g) { let _ = out.send(FromReader::Failed("SDR_SETTING", e.to_string())); } }
                    _ => {}
                }
                let mut buf = vec![Complex32::new(0.0, 0.0); BUF];
                match rx.read(&mut buf, 250_000) {
                    Ok(ReadOutcome::Samples(n)) => { consecutive_timeouts = 0; buf.truncate(n); counters.lock().unwrap().samples += n as u64; if !push(buf) { return; } }
                    Ok(ReadOutcome::Overflow) => counters.lock().unwrap().overflows += 1,
                    Ok(ReadOutcome::Timeout) => {
                        counters.lock().unwrap().timeouts += 1;
                        consecutive_timeouts += 1;
                        // Two seconds without samples: the receiver is gone (unplugged, sleep, driver reset).
                        if consecutive_timeouts >= 8 { let _ = out.send(FromReader::Lost("no samples for 2 seconds".into())); return; }
                    }
                    Err(e) => { let _ = out.send(FromReader::Lost(e.to_string())); return; }
                }
            }
        }
        SourceSpec::Sim { faults } => {
            let mut sim = SimSource::demo(params.rate_hz as f64, params.center_hz);
            let _ = out.send(FromReader::Started { label: "Simulated receiver".into(), gain_range: Some((0.0, 49.6)) });
            let started = Instant::now();
            let mut produced = 0u64;
            let mut reads = 0u32;
            loop {
                match ctl.try_recv() {
                    Ok(Control::Stop) | Err(mpsc::TryRecvError::Disconnected) => return,
                    Ok(Control::Tune(hz)) => sim.set_center(hz),
                    _ => {}
                }
                if faults.freeze_after_ms.is_some_and(|ms| started.elapsed() >= Duration::from_millis(ms)) {
                    std::thread::sleep(Duration::from_secs(30));
                    return;
                }
                if faults.disconnect_after_ms.is_some_and(|ms| started.elapsed() >= Duration::from_millis(ms)) {
                    let _ = out.send(FromReader::Lost("simulated disconnect".into()));
                    return;
                }
                // Pace like real hardware.
                let due = Duration::from_secs_f64(produced as f64 / params.rate_hz as f64);
                if let Some(wait) = due.checked_sub(started.elapsed()) { std::thread::sleep(wait.min(Duration::from_millis(50))); }
                reads += 1;
                if faults.overflow_every.is_some_and(|n| reads.is_multiple_of(n.max(1))) { counters.lock().unwrap().overflows += 1; }
                let buf = sim.block(BUF);
                produced += BUF as u64;
                counters.lock().unwrap().samples += BUF as u64;
                if !push(buf) { return; }
            }
        }
    }
}

struct Wav { file: std::fs::File, path: String, samples: u64 }
impl Wav {
    fn create(path: &std::path::Path) -> std::io::Result<Wav> {
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(path)?;
        file.write_all(&[0u8; 44])?;
        Ok(Wav { file, path: path.to_string_lossy().into_owned(), samples: 0 })
    }
    fn write(&mut self, pcm: &[i16]) -> std::io::Result<()> {
        let bytes: Vec<u8> = pcm.iter().flat_map(|s| s.to_le_bytes()).collect();
        self.file.write_all(&bytes)?;
        self.samples += pcm.len() as u64;
        Ok(())
    }
    fn finish(mut self) -> std::io::Result<(String, u64)> {
        let data = (self.samples * 2) as u32;
        let mut h = Vec::with_capacity(44);
        h.extend_from_slice(b"RIFF"); h.extend_from_slice(&(36 + data).to_le_bytes()); h.extend_from_slice(b"WAVEfmt ");
        h.extend_from_slice(&16u32.to_le_bytes()); h.extend_from_slice(&1u16.to_le_bytes()); h.extend_from_slice(&1u16.to_le_bytes());
        h.extend_from_slice(&AUDIO_RATE.to_le_bytes()); h.extend_from_slice(&(AUDIO_RATE * 2).to_le_bytes()); h.extend_from_slice(&2u16.to_le_bytes()); h.extend_from_slice(&16u16.to_le_bytes());
        h.extend_from_slice(b"data"); h.extend_from_slice(&data.to_le_bytes());
        self.file.seek(SeekFrom::Start(0))?;
        self.file.write_all(&h)?;
        self.file.sync_all()?;
        Ok((self.path, 44 + data as u64))
    }
}

/// Runs a session until `Control::Stop`, the receiver is lost, or the control channel closes.
pub fn run(params: StartParams, controls: Receiver<Control>, mut emit: impl FnMut(Event) -> bool) {
    let (dev_tx, dev_rx) = mpsc::channel::<Control>();
    let (data_tx, data_rx) = mpsc::sync_channel::<FromReader>(QUEUE);
    let counters = std::sync::Arc::new(std::sync::Mutex::new(Counters::default()));
    let reader_counters = counters.clone();
    let p = params.clone();
    let kind = if matches!(params.source, SourceSpec::Device { .. }) { "hardware" } else { "simulated" };
    let stall = if let SourceSpec::Sim { faults } = &params.source { faults.stall_dsp_ms } else { None };
    let handle = std::thread::spawn(move || reader(p, dev_rx, data_tx, reader_counters));
    let (mut center, mut gain, mut label, mut gain_range) = (params.center_hz, params.gain_db, String::new(), None);
    let mut demod: Option<Demod> = None;
    let (mut mode, mut offset) = (Mode::Off, 0.0f64);
    let mut spectrum = Spectrum::new(2048);
    let (mut floor_db, mut seq, mut audio_seq) = (-90.0f32, 0u64, 0u64);
    let mut audio: Vec<f32> = Vec::with_capacity(AUDIO_RATE as usize);
    let mut wav: Option<Wav> = None;
    let frame_every = Duration::from_millis(1000 / params.fps.clamp(1, 30) as u64);
    let (mut last_frame, mut last_stats, mut last_rec) = (Instant::now(), Instant::now(), Instant::now());
    let (mut cpu0, mut frame_ms) = (cpu_seconds(), 0f32);
    let mut window: std::collections::VecDeque<(Instant, u64)> = std::collections::VecDeque::from([(Instant::now(), 0)]);
    let status = |state: &'static str, label: &str, center: f64, gain: Option<f64>, gain_range, mode, offset| Event::Status {
        state, kind, label: label.to_string(), rate_hz: params.rate_hz, center_hz: center, gain_db: gain, gain_range, mode, offset_hz: offset };
    let finish_wav = |wav: Option<Wav>, reason: Option<String>| -> Option<Event> {
        wav.map(|w| { let secs = w.samples as f64 / AUDIO_RATE as f64; match w.finish() {
            Ok((path, bytes)) => Event::Recording { state: "saved", path, seconds: secs, bytes, reason },
            Err(e) => Event::Error { code: "SDR_RECORDING", message: format!("could not finish the recording: {}", e.kind()) } } })
    };
    let mut ended = "stopped";
    // "streaming" is reported only once the receiver is open and delivering.
    let mut opened = false;
    // Watchdog: a driver may stop delivering without ever returning from a read (for example
    // when the receiver is unplugged). The DSP loop notices on its own.
    let mut last_samples = Instant::now();
    'session: loop {
        // Controls from the app.
        loop {
            match controls.try_recv() {
                Ok(Control::Stop) | Err(mpsc::TryRecvError::Disconnected) => { let _ = dev_tx.send(Control::Stop); break 'session; }
                Ok(Control::Tune(hz)) => { center = hz; let _ = dev_tx.send(Control::Tune(hz)); emit(status(if opened { "streaming" } else { "starting" }, &label, center, gain, gain_range, mode, offset)); }
                Ok(Control::Gain(g)) => { gain = g; let _ = dev_tx.send(Control::Gain(g)); emit(status(if opened { "streaming" } else { "starting" }, &label, center, gain, gain_range, mode, offset)); }
                Ok(Control::Demod { mode: m, offset_hz, deemphasis_us }) => {
                    mode = m; offset = offset_hz;
                    demod = if m == Mode::Off { None } else { Some(Demod::new(params.rate_hz, m, offset_hz, deemphasis_us)) };
                    emit(status(if opened { "streaming" } else { "starting" }, &label, center, gain, gain_range, mode, offset));
                }
                Ok(Control::Record(Some(path))) => {
                    if let Some(e) = finish_wav(wav.take(), Some("replaced by a new recording".into())) { emit(e); }
                    match Wav::create(&path) {
                        Ok(w) => { emit(Event::Recording { state: "recording", path: w.path.clone(), seconds: 0.0, bytes: 44, reason: None }); wav = Some(w); }
                        Err(e) => { emit(Event::Error { code: "SDR_RECORDING", message: format!("could not create the recording: {}", e.kind()) }); }
                    }
                }
                Ok(Control::Record(None)) => { if let Some(e) = finish_wav(wav.take(), None) { emit(e); } }
                Err(mpsc::TryRecvError::Empty) => break,
            }
        }
        match data_rx.recv_timeout(Duration::from_millis(100)) {
            Ok(FromReader::Started { label: l, gain_range: r }) => {
                label = l; gain_range = r; opened = true;
                // Rates are measured from the moment the device is open.
                window.clear();
                window.push_back((Instant::now(), counters.lock().unwrap().samples));
                emit(status("streaming", &label, center, gain, gain_range, mode, offset));
            }
            Ok(FromReader::Failed(code, message)) => { emit(Event::Error { code, message }); ended = "error"; break 'session; }
            Ok(FromReader::Lost(why)) => { emit(Event::Error { code: "SDR_LOST", message: format!("receiver lost: {why}") }); ended = "lost"; break 'session; }
            Ok(FromReader::Samples(buf)) => {
                last_samples = Instant::now();
                { let mut c = counters.lock().unwrap(); c.queued = c.queued.saturating_sub(1); }
                let t0 = Instant::now();
                if let Some(ms) = stall { std::thread::sleep(Duration::from_millis(ms)); }
                spectrum.add(&buf, 2);
                if let Some(d) = demod.as_mut() { d.process(&buf, &mut audio); }
                if last_frame.elapsed() >= frame_every && spectrum.ready() {
                    last_frame = Instant::now();
                    let db = spectrum.take();
                    let mut sorted = db.clone();
                    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                    floor_db += 0.1 * (sorted[sorted.len() / 5] - floor_db);
                    let (min_db, range_db) = (floor_db - 10.0, 70.0);
                    seq += 1;
                    if !emit(Event::Spectrum { seq, center_hz: center, rate_hz: params.rate_hz, min_db, range_db,
                        bins: base64::engine::general_purpose::STANDARD.encode(quantise(&db, SPECTRUM_BINS, min_db, range_db)) }) { break 'session; }
                    frame_ms = t0.elapsed().as_secs_f32() * 1000.0;
                }
                if audio.len() >= AUDIO_RATE as usize / 25 {
                    let pcm: Vec<i16> = audio.drain(..).map(|v| (v.clamp(-1.0, 1.0) * 30_000.0) as i16).collect();
                    if let Some(w) = wav.as_mut() {
                        if let Err(e) = w.write(&pcm) { emit(Event::Error { code: "SDR_RECORDING", message: format!("recording stopped: {}", e.kind()) }); let _ = finish_wav(wav.take(), Some("write error".into())); }
                        else if w.samples / AUDIO_RATE as u64 >= MAX_RECORDING_SECONDS { if let Some(e) = finish_wav(wav.take(), Some("reached the 2-hour limit".into())) { emit(e); } }
                    }
                    audio_seq += 1;
                    let level = demod.as_ref().map(|d| d.level_dbfs).unwrap_or(-120.0);
                    let bytes: Vec<u8> = pcm.iter().flat_map(|s| s.to_le_bytes()).collect();
                    if !emit(Event::Audio { seq: audio_seq, rate: AUDIO_RATE, pcm: base64::engine::general_purpose::STANDARD.encode(bytes), level_dbfs: level }) { break 'session; }
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => { ended = "error"; break 'session; }
        }
        if opened && last_samples.elapsed() >= STALL {
            emit(Event::Error { code: "SDR_LOST", message: format!("receiver lost: no samples for {} seconds (unplugged or stalled)", STALL.as_secs()) });
            ended = "lost";
            break 'session;
        }
        if let Some(w) = wav.as_ref() {
            if last_rec.elapsed() >= Duration::from_secs(1) { last_rec = Instant::now(); emit(Event::Recording { state: "recording", path: w.path.clone(), seconds: w.samples as f64 / AUDIO_RATE as f64, bytes: 44 + w.samples * 2, reason: None }); }
        }
        if last_stats.elapsed() >= Duration::from_secs(1) {
            let wall = last_stats.elapsed().as_secs_f64();
            last_stats = Instant::now();
            let c = counters.lock().unwrap();
            let cpu = cpu_seconds();
            window.push_back((last_stats, c.samples));
            while window.len() > 4 { window.pop_front(); }
            let (t0, s0) = window[0];
            let span = last_stats.duration_since(t0).as_secs_f64();
            let rate = if window.len() >= 2 && span > 0.0 { (c.samples - s0) as f64 / span } else { 0.0 };
            let ev = Event::Stats { samples_per_sec: rate, expected_per_sec: params.rate_hz as f64, total_samples: c.samples, overflows: c.overflows, dropped_buffers: c.dropped,
                timeouts: c.timeouts, cpu_pct: (100.0 * (cpu - cpu0) / wall) as f32, frame_ms, queue: c.queued, pilot_db: demod.as_ref().and_then(|d| d.pilot_db),
                level_dbfs: demod.as_ref().map(|d| d.level_dbfs).unwrap_or(-120.0) };
            cpu0 = cpu;
            drop(c);
            emit(ev);
        }
    }
    drop(data_rx);
    let _ = dev_tx.send(Control::Stop);
    // Never wait forever for a driver call that does not return: after 2 s the reader is
    // left behind (the worker process exits or is stopped by the core, which frees the device).
    let deadline = Instant::now() + Duration::from_secs(2);
    while !handle.is_finished() && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(10)); }
    if handle.is_finished() { let _ = handle.join(); } else {
        emit(Event::Error { code: "SDR_DRIVER_STUCK", message: "the receiver driver did not return; the receiver process will be restarted on the next start".into() });
    }
    if let Some(e) = finish_wav(wav.take(), Some(format!("session {ended}"))) { emit(e); }
    emit(status(ended, &label, center, gain, gain_range, mode, offset));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    fn sim(faults: Faults) -> StartParams { StartParams { source: SourceSpec::Sim { faults }, rate_hz: 2_400_000, center_hz: 98.0e6, gain_db: None, ppm: 0.0, fps: 20 } }

    fn session(params: StartParams, script: Vec<(u64, Control)>) -> Vec<Event> {
        let (tx, rx) = mpsc::channel();
        let events = Arc::new(Mutex::new(vec![]));
        let ev = events.clone();
        let h = std::thread::spawn(move || run(params, rx, |e| { ev.lock().unwrap().push(e); true }));
        let start = Instant::now();
        let script_last = script.last().map(|(_, c)| c.clone());
        for (at_ms, c) in script {
            if let Some(w) = Duration::from_millis(at_ms).checked_sub(start.elapsed()) { std::thread::sleep(w); }
            if tx.send(c).is_err() { break; }
        }
        let ends_with_stop = matches!(script_last, Some(Control::Stop));
        let t = Instant::now();
        // Guard against a hung session instead of blocking the test run forever.
        while !h.is_finished() { assert!(t.elapsed() < Duration::from_secs(10), "session did not end"); std::thread::sleep(Duration::from_millis(10)); }
        h.join().unwrap();
        if ends_with_stop { assert!(t.elapsed() < Duration::from_millis(800), "stop took {:?}", t.elapsed()); }
        drop(tx);
        Arc::try_unwrap(events).unwrap().into_inner().unwrap()
    }

    #[test]
    fn simulated_session_streams_spectrum_audio_stats_and_stops_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let wav = dir.path().join("rec.wav");
        let ev = session(sim(Faults::default()), vec![
            (100, Control::Demod { mode: Mode::Wfm, offset_hz: 300_000.0, deemphasis_us: 75.0 }),
            (200, Control::Record(Some(wav.clone()))), (1_400, Control::Record(None)), (2_300, Control::Stop)]);
        let spectra = ev.iter().filter(|e| matches!(e, Event::Spectrum { .. })).count();
        let audio = ev.iter().filter(|e| matches!(e, Event::Audio { .. })).count();
        assert!(spectra >= 30, "spectrum frames {spectra}");
        assert!(audio >= 30, "audio chunks {audio}");
        let stats: Vec<_> = ev.iter().filter_map(|e| if let Event::Stats { samples_per_sec, pilot_db, .. } = e { Some((*samples_per_sec, *pilot_db)) } else { None }).collect();
        assert!(stats.iter().any(|(s, _)| (*s - 2_400_000.0).abs() < 240_000.0), "paced at the sample rate: {stats:?}");
        assert!(stats.iter().any(|(_, p)| p.is_some_and(|p| p > 15.0)), "stereo pilot of the simulated 98.3 MHz station: {stats:?}");
        let saved = ev.iter().find_map(|e| if let Event::Recording { state: "saved", path, seconds, .. } = e { Some((path.clone(), *seconds)) } else { None }).expect("saved");
        let bytes = std::fs::read(&saved.0).unwrap();
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()) as usize, bytes.len() - 44, "WAV header matches data");
        assert!((saved.1 - 1.2).abs() < 0.4, "about 1.2 s recorded: {}", saved.1);
        assert!(matches!(ev.last(), Some(Event::Status { state: "stopped", kind: "simulated", .. })));
    }

    #[test]
    fn a_lost_receiver_ends_the_session_and_keeps_the_recording() {
        let dir = tempfile::tempdir().unwrap();
        let ev = session(sim(Faults { disconnect_after_ms: Some(900), ..Faults::default() }), vec![
            (50, Control::Demod { mode: Mode::Nfm, offset_hz: 0.0, deemphasis_us: 75.0 }), (100, Control::Record(Some(dir.path().join("a.wav"))))]);
        assert!(ev.iter().any(|e| matches!(e, Event::Error { code: "SDR_LOST", .. })));
        assert!(ev.iter().any(|e| matches!(e, Event::Recording { state: "saved", .. })), "recording finalised on loss");
        assert!(matches!(ev.last(), Some(Event::Status { state: "lost", .. })));
    }

    #[test]
    fn a_reader_stuck_in_the_driver_is_reported_lost_and_not_waited_for() {
        let dir = tempfile::tempdir().unwrap();
        let t = Instant::now();
        let ev = session(sim(Faults { freeze_after_ms: Some(500), ..Faults::default() }), vec![
            (50, Control::Demod { mode: Mode::Wfm, offset_hz: 300_000.0, deemphasis_us: 75.0 }), (100, Control::Record(Some(dir.path().join("f.wav"))))]);
        let took = t.elapsed();
        assert!(ev.iter().any(|e| matches!(e, Event::Error { code: "SDR_LOST", message } if message.contains("no samples"))), "watchdog fired");
        assert!(ev.iter().any(|e| matches!(e, Event::Error { code: "SDR_DRIVER_STUCK", .. })), "stuck reader reported");
        assert!(ev.iter().any(|e| matches!(e, Event::Recording { state: "saved", .. })), "recording finalised");
        assert!(matches!(ev.last(), Some(Event::Status { state: "lost", .. })));
        assert!(took < Duration::from_millis(6_500), "ended in {took:?} (3 s watchdog + 2 s join limit)");
    }

    #[test]
    fn a_slow_consumer_drops_whole_buffers_instead_of_growing_or_stalling_the_reader() {
        let ev = session(sim(Faults { stall_dsp_ms: Some(30), ..Faults::default() }), vec![(2_600, Control::Stop)]);
        let dropped = ev.iter().filter_map(|e| if let Event::Stats { dropped_buffers, .. } = e { Some(*dropped_buffers) } else { None }).max().unwrap();
        assert!(dropped > 10, "dropped buffers counted: {dropped}");
    }

    #[test]
    fn recordings_never_overwrite_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("exists.wav");
        std::fs::write(&path, b"keep me").unwrap();
        let ev = session(sim(Faults::default()), vec![(50, Control::Demod { mode: Mode::Am, offset_hz: 0.0, deemphasis_us: 75.0 }), (100, Control::Record(Some(path.clone()))), (400, Control::Stop)]);
        assert!(ev.iter().any(|e| matches!(e, Event::Error { code: "SDR_RECORDING", .. })));
        assert_eq!(std::fs::read(&path).unwrap(), b"keep me");
    }
}
