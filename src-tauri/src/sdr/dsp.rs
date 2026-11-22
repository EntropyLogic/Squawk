//! Receive-only DSP: spectrum, channel selection, decimation and FM/AM demodulation to
//! 48 kHz mono audio. Device sample rates are multiples of 240 kHz, so every chain uses
//! integer decimation: device → 240 kHz (channel) → 48 kHz (audio).

use rustfft::num_complex::Complex32;
use rustfft::{Fft, FftPlanner};
use std::f32::consts::PI;
use std::sync::Arc;

pub const CHANNEL_RATE: u32 = 240_000;
pub const AUDIO_RATE: u32 = 48_000;
/// Sample rates Squawk offers (all multiples of 240 kHz within RTL-SDR's supported range).
pub const RATES: [u32; 4] = [960_000, 1_200_000, 1_920_000, 2_400_000];

/// Windowed-sinc low-pass taps (Blackman), unity DC gain. `cutoff` is a fraction of the input rate.
pub fn lowpass(taps: usize, cutoff: f32) -> Vec<f32> {
    let m = (taps - 1) as f32;
    let mut h: Vec<f32> = (0..taps).map(|n| {
        let x = n as f32 - m / 2.0;
        let sinc = if x == 0.0 { 2.0 * cutoff } else { (2.0 * PI * cutoff * x).sin() / (PI * x) };
        let w = 0.42 - 0.5 * (2.0 * PI * n as f32 / m).cos() + 0.08 * (4.0 * PI * n as f32 / m).cos();
        sinc * w
    }).collect();
    let sum: f32 = h.iter().sum();
    h.iter_mut().for_each(|v| *v /= sum);
    h
}

/// FIR low-pass + integer decimation for complex samples (computes only kept outputs).
pub struct Decimator { taps: Vec<f32>, hist: Vec<Complex32>, pos: usize, factor: usize, phase: usize }
impl Decimator {
    pub fn new(factor: usize, cutoff_of_output: f32, taps: usize) -> Decimator {
        // cutoff_of_output is a fraction of the OUTPUT rate (e.g. 0.4 keeps 80% of the output band).
        let t = lowpass(taps, cutoff_of_output / factor as f32);
        Decimator { hist: vec![Complex32::new(0.0, 0.0); t.len()], taps: t, pos: 0, factor, phase: 0 }
    }
    pub fn process(&mut self, input: &[Complex32], out: &mut Vec<Complex32>) {
        let n = self.taps.len();
        for &s in input {
            self.hist[self.pos] = s;
            self.pos = (self.pos + 1) % n;
            self.phase += 1;
            if self.phase == self.factor {
                self.phase = 0;
                let mut acc = Complex32::new(0.0, 0.0);
                for (k, &t) in self.taps.iter().enumerate() { acc += self.hist[(self.pos + k) % n] * t; }
                out.push(acc);
            }
        }
    }
}

/// Real-valued FIR decimator (audio).
pub struct RealDecimator { taps: Vec<f32>, hist: Vec<f32>, pos: usize, factor: usize, phase: usize }
impl RealDecimator {
    pub fn new(factor: usize, cutoff_of_input: f32, taps: usize) -> RealDecimator {
        let t = lowpass(taps, cutoff_of_input);
        RealDecimator { hist: vec![0.0; t.len()], taps: t, pos: 0, factor, phase: 0 }
    }
    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        let n = self.taps.len();
        for &s in input {
            self.hist[self.pos] = s;
            self.pos = (self.pos + 1) % n;
            self.phase += 1;
            if self.phase == self.factor {
                self.phase = 0;
                out.push(self.taps.iter().enumerate().map(|(k, &t)| self.hist[(self.pos + k) % n] * t).sum());
            }
        }
    }
}

/// Complex oscillator for frequency shifting (phase kept in f64 to avoid drift).
pub struct Nco { phase: f64, step: f64 }
impl Nco {
    pub fn new(shift_hz: f64, rate: f64) -> Nco { Nco { phase: 0.0, step: 2.0 * std::f64::consts::PI * shift_hz / rate } }
    pub fn set(&mut self, shift_hz: f64, rate: f64) { self.step = 2.0 * std::f64::consts::PI * shift_hz / rate; }
    pub fn mix(&mut self, buf: &mut [Complex32]) {
        for s in buf.iter_mut() {
            *s *= Complex32::new(self.phase.cos() as f32, self.phase.sin() as f32);
            self.phase = (self.phase + self.step) % (2.0 * std::f64::consts::PI);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode { Off, Wfm, Nfm, Am }

/// Channel selection + demodulation to 48 kHz audio.
pub struct Demod {
    pub mode: Mode,
    rate: u32,
    offset_hz: f64,
    nco: Nco,
    dec1: Decimator,
    chan: Vec<Complex32>,
    prev: Complex32,
    deemph: f32,
    deemph_alpha: f32,
    dc: f32,
    agc: f32,
    audio_dec: RealDecimator,
    baseband: Vec<f32>,
    pub pilot_db: Option<f32>,
    pilot_buf: Vec<f32>,
    pub level_dbfs: f32,
}

impl Demod {
    pub fn new(rate: u32, mode: Mode, offset_hz: f64, deemphasis_us: f32) -> Demod {
        assert!(rate.is_multiple_of(CHANNEL_RATE), "device rate must be a multiple of 240 kHz");
        // WFM keeps ~±100 kHz of the 240 kHz channel; NFM/AM narrow to ±12.5/±5 kHz before demodulation.
        let cutoff = match mode { Mode::Wfm | Mode::Off => 0.42, Mode::Nfm => 0.052, Mode::Am => 0.025 };
        let factor = (rate / CHANNEL_RATE) as usize;
        let audio_cut = match mode { Mode::Wfm => 15_000.0, Mode::Nfm => 4_000.0, _ => 5_000.0 } / CHANNEL_RATE as f32;
        Demod {
            mode, rate, offset_hz, nco: Nco::new(-offset_hz, rate as f64), dec1: Decimator::new(factor, cutoff, 16 * factor + 1),
            chan: Vec::new(), prev: Complex32::new(1.0, 0.0), deemph: 0.0,
            deemph_alpha: 1.0 - (-1.0 / (CHANNEL_RATE as f32 * deemphasis_us.max(1.0) * 1e-6)).exp(),
            dc: 0.0, agc: 1.0, audio_dec: RealDecimator::new((CHANNEL_RATE / AUDIO_RATE) as usize, audio_cut, 81), baseband: Vec::new(),
            pilot_db: None, pilot_buf: Vec::new(), level_dbfs: -120.0,
        }
    }

    pub fn set_offset(&mut self, offset_hz: f64) { self.offset_hz = offset_hz; self.nco.set(-offset_hz, self.rate as f64); }
    pub fn offset(&self) -> f64 { self.offset_hz }

    /// Processes device samples; appends audio (48 kHz, roughly −1..1) to `audio`.
    pub fn process(&mut self, iq: &[Complex32], audio: &mut Vec<f32>) {
        if self.mode == Mode::Off { return; }
        let mut work = iq.to_vec();
        self.nco.mix(&mut work);
        self.chan.clear();
        self.dec1.process(&work, &mut self.chan);
        if self.chan.is_empty() { return; }
        let p: f32 = self.chan.iter().map(|c| c.norm_sqr()).sum::<f32>() / self.chan.len() as f32;
        self.level_dbfs = 10.0 * (p + 1e-20).log10();
        self.baseband.clear();
        match self.mode {
            Mode::Wfm | Mode::Nfm => {
                let gain = if self.mode == Mode::Wfm { CHANNEL_RATE as f32 / (2.0 * PI * 75_000.0) } else { CHANNEL_RATE as f32 / (2.0 * PI * 5_000.0) };
                for &c in &self.chan {
                    let v = (c * self.prev.conj()).arg() * gain;
                    self.prev = c;
                    if self.mode == Mode::Wfm { self.pilot_buf.push(v); }
                    self.deemph += self.deemph_alpha * (v - self.deemph);
                    self.baseband.push(if self.mode == Mode::Wfm { self.deemph } else { v });
                }
                if self.pilot_buf.len() >= CHANNEL_RATE as usize / 2 {
                    self.pilot_db = Some(tone_ratio_db(&self.pilot_buf, 19_000.0, CHANNEL_RATE as f32));
                    self.pilot_buf.clear();
                }
            }
            Mode::Am => {
                for &c in &self.chan {
                    let m = c.norm();
                    self.dc += 0.0005 * (m - self.dc);
                    self.agc += 0.0005 * (self.dc.max(1e-6) - self.agc);
                    self.baseband.push((m - self.dc) / self.agc.max(1e-6) * 0.5);
                }
            }
            Mode::Off => {}
        }
        self.audio_dec.process(&self.baseband, audio);
    }
}

/// Power of a tone relative to the mean of tones 2 kHz either side, in dB (Goertzel).
pub fn tone_ratio_db(x: &[f32], f: f32, rate: f32) -> f32 {
    let g = |f: f32| {
        let w = 2.0 * PI * f / rate;
        let c = 2.0 * w.cos();
        let (mut s1, mut s2) = (0f32, 0f32);
        for &v in x { let s = v + c * s1 - s2; s2 = s1; s1 = s; }
        (s1 * s1 + s2 * s2 - c * s1 * s2).max(1e-20)
    };
    10.0 * (g(f) / ((g(f - 2_000.0) + g(f + 2_000.0)) / 2.0)).log10()
}

/// Averaged power spectrum (dBFS), FFT-shifted so bin 0 is the lowest frequency.
pub struct Spectrum { fft: Arc<dyn Fft<f32>>, win: Vec<f32>, acc: Vec<f32>, count: usize, pub size: usize, scratch: Vec<Complex32> }
impl Spectrum {
    pub fn new(size: usize) -> Spectrum {
        let fft = FftPlanner::<f32>::new().plan_fft_forward(size);
        let win: Vec<f32> = (0..size).map(|i| 0.5 - 0.5 * (2.0 * PI * i as f32 / size as f32).cos()).collect();
        let wsum: f32 = win.iter().sum();
        let win = win.iter().map(|w| w / wsum).collect(); // normalise so a full-scale tone reads ~0 dBFS
        Spectrum { fft, win, acc: vec![0.0; size], count: 0, size, scratch: vec![Complex32::new(0.0, 0.0); size] }
    }
    /// Adds as many whole FFT blocks of `iq` as fit (at most `max_blocks`).
    pub fn add(&mut self, iq: &[Complex32], max_blocks: usize) {
        for block in iq.chunks_exact(self.size).take(max_blocks) {
            for (d, (s, w)) in self.scratch.iter_mut().zip(block.iter().zip(&self.win)) { *d = s * w; }
            self.fft.process(&mut self.scratch);
            for (a, v) in self.acc.iter_mut().zip(&self.scratch) { *a += v.norm_sqr(); }
            self.count += 1;
        }
    }
    pub fn ready(&self) -> bool { self.count > 0 }
    /// Returns the averaged spectrum in dBFS (FFT-shifted) and resets the average.
    pub fn take(&mut self) -> Vec<f32> {
        let n = self.size;
        let c = self.count.max(1) as f32;
        let out = (0..n).map(|i| 10.0 * (self.acc[(i + n / 2) % n] / c + 1e-20).log10()).collect();
        self.acc.iter_mut().for_each(|a| *a = 0.0);
        self.count = 0;
        out
    }
}

/// Reduces `db` to `bins` columns (max of each group) and quantises to bytes over [min, min+range].
pub fn quantise(db: &[f32], bins: usize, min_db: f32, range_db: f32) -> Vec<u8> {
    let group = (db.len() / bins).max(1);
    db.chunks(group).take(bins).map(|g| {
        let v = g.iter().cloned().fold(f32::MIN, f32::max);
        (((v - min_db) / range_db).clamp(0.0, 1.0) * 255.0).round() as u8
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sdr::sim::{Signal, SimSource};

    fn tone_power(x: &[f32], f: f32, rate: f32) -> f32 {
        let w = 2.0 * PI * f / rate; let c = 2.0 * w.cos(); let (mut s1, mut s2) = (0f32, 0f32);
        for &v in x { let s = v + c * s1 - s2; s2 = s1; s1 = s; }
        (s1 * s1 + s2 * s2 - c * s1 * s2) / x.len() as f32
    }

    #[test]
    fn spectrum_puts_a_tone_in_the_right_bin() {
        let rate = 2_400_000.0;
        let mut sim = SimSource::new(rate, 100.0e6, vec![Signal::Carrier { hz: 100.3e6, dbfs: -20.0 }], -80.0, 1);
        let mut spec = Spectrum::new(2048);
        let iq = sim.block(2048 * 8);
        spec.add(&iq, 8);
        let db = spec.take();
        let peak = db.iter().enumerate().fold((0, f32::MIN), |a, (i, v)| if *v > a.1 { (i, *v) } else { a });
        let expected = 1024.0 + 0.3e6 / rate * 2048.0;
        assert!((peak.0 as f64 - expected).abs() <= 1.0, "peak bin {} expected {expected}", peak.0);
        assert!((peak.1 + 20.0).abs() < 3.0, "level {} dBFS", peak.1);
    }

    #[test]
    fn decimator_keeps_the_channel_and_rejects_neighbours() {
        let rate = 2_400_000.0;
        for (offset, expect_pass) in [(20_000.0, true), (400_000.0, false)] {
            let mut sim = SimSource::new(rate, 100.0e6, vec![Signal::Carrier { hz: 100.0e6 + offset, dbfs: -10.0 }], -200.0, 2);
            let mut dec = Decimator::new(10, 0.42, 161);
            let mut out = vec![];
            dec.process(&sim.block(240_000), &mut out);
            let p: f32 = out[200..].iter().map(|c| c.norm_sqr()).sum::<f32>() / (out.len() - 200) as f32;
            let db = 10.0 * p.log10();
            if expect_pass { assert!((db + 10.0).abs() < 1.0, "in-band {db}"); } else { assert!(db < -70.0, "out-of-band leaked: {db} dBFS"); }
        }
    }

    #[test]
    fn wfm_demod_recovers_programme_audio_and_detects_the_stereo_pilot() {
        let rate = 2_400_000;
        let station = 98.3e6;
        let mut sim = SimSource::new(rate as f64, 98.0e6, vec![Signal::Wfm { hz: station, dbfs: -20.0, tone_hz: 1_000.0, pilot: true }], -70.0, 3);
        let mut d = Demod::new(rate, Mode::Wfm, station - 98.0e6, 75.0);
        let mut audio = vec![];
        for _ in 0..10 { d.process(&sim.block(rate as usize / 10), &mut audio); }
        assert!((audio.len() as i64 - 48_000).abs() < 200, "48 kHz audio: {}", audio.len());
        let a = &audio[4_800..];
        let (p1k, p3k) = (tone_power(a, 1_000.0, 48_000.0), tone_power(a, 3_000.0, 48_000.0));
        assert!(10.0 * (p1k / p3k).log10() > 30.0, "1 kHz programme tone dominates");
        assert!(d.pilot_db.unwrap() > 15.0, "pilot {:?}", d.pilot_db);
    }

    #[test]
    fn nfm_and_am_demod_recover_a_1_khz_tone() {
        let rate = 1_920_000;
        for (mode, sig) in [(Mode::Nfm, Signal::Nfm { hz: 146.52e6, dbfs: -30.0, tone_hz: 1_000.0 }), (Mode::Am, Signal::Am { hz: 146.52e6, dbfs: -30.0, tone_hz: 1_000.0 })] {
            let mut sim = SimSource::new(rate as f64, 146.4e6, vec![sig], -80.0, 4);
            let mut d = Demod::new(rate, mode, 120_000.0, 75.0);
            let mut audio = vec![];
            for _ in 0..5 { d.process(&sim.block(rate as usize / 10), &mut audio); }
            let a = &audio[4_800..];
            let ratio = 10.0 * (tone_power(a, 1_000.0, 48_000.0) / tone_power(a, 2_500.0, 48_000.0)).log10();
            assert!(ratio > 25.0, "{mode:?}: 1 kHz tone ratio {ratio} dB");
        }
    }

    #[test]
    fn quantise_reduces_and_clamps() {
        let q = quantise(&[-120.0, -60.0, -20.0, 0.0, 10.0, -200.0], 3, -100.0, 100.0);
        assert_eq!(q, vec![102, 255, 255]);
    }
}
