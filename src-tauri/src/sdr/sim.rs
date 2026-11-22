//! A synthetic receiver for tests and demos (always labelled SIMULATED in the UI).
//! Signals are generated with continuous phase across blocks, plus Gaussian noise from a
//! deterministic generator, so DSP tests are exact and repeatable.

use rustfft::num_complex::Complex32;
use std::f64::consts::PI;

#[derive(Debug, Clone)]
pub enum Signal {
    Carrier { hz: f64, dbfs: f32 },
    /// Broadcast FM: 75 kHz deviation, programme tone, optional 19 kHz stereo pilot.
    Wfm { hz: f64, dbfs: f32, tone_hz: f64, pilot: bool },
    /// Narrowband FM: 5 kHz deviation.
    Nfm { hz: f64, dbfs: f32, tone_hz: f64 },
    /// AM, 50 % modulation.
    Am { hz: f64, dbfs: f32, tone_hz: f64 },
}

pub struct SimSource { pub rate: f64, pub center: f64, signals: Vec<Signal>, phases: Vec<f64>, noise: f32, t: u64, rng: u64 }

impl SimSource {
    pub fn new(rate: f64, center: f64, signals: Vec<Signal>, noise_dbfs: f32, seed: u64) -> SimSource {
        let n = signals.len();
        SimSource { rate, center, signals, phases: vec![0.0; n], noise: 10f32.powf(noise_dbfs / 20.0) / std::f32::consts::SQRT_2, t: 0, rng: seed.max(1) }
    }

    /// A few stations for the demo source, around a given centre.
    pub fn demo(rate: f64, center: f64) -> SimSource {
        SimSource::new(rate, center, vec![
            Signal::Wfm { hz: 98.3e6, dbfs: -25.0, tone_hz: 1_000.0, pilot: true },
            Signal::Wfm { hz: 99.1e6, dbfs: -38.0, tone_hz: 700.0, pilot: false },
            Signal::Nfm { hz: 146.52e6, dbfs: -45.0, tone_hz: 1_000.0 },
            Signal::Nfm { hz: 162.55e6, dbfs: -40.0, tone_hz: 1_050.0 },
            Signal::Am { hz: 119.1e6, dbfs: -42.0, tone_hz: 800.0 },
        ], -75.0, 7)
    }

    pub fn set_center(&mut self, hz: f64) { self.center = hz; }

    fn gauss(&mut self) -> f32 {
        let mut next = || { self.rng ^= self.rng << 13; self.rng ^= self.rng >> 7; self.rng ^= self.rng << 17; (self.rng >> 11) as f64 / (1u64 << 53) as f64 };
        let (u1, u2) = (next().max(1e-12), next());
        ((-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()) as f32
    }

    pub fn block(&mut self, n: usize) -> Vec<Complex32> {
        let mut out = vec![Complex32::new(0.0, 0.0); n];
        for (k, s) in out.iter_mut().enumerate() {
            let t = (self.t + k as u64) as f64 / self.rate;
            for (i, sig) in self.signals.iter().enumerate() {
                let (hz, dbfs) = match sig { Signal::Carrier { hz, dbfs } | Signal::Wfm { hz, dbfs, .. } | Signal::Nfm { hz, dbfs, .. } | Signal::Am { hz, dbfs, .. } => (*hz, *dbfs) };
                let off = hz - self.center;
                if off.abs() > self.rate / 2.0 { continue; }
                let a = 10f32.powf(dbfs / 20.0);
                let (amp, inst) = match sig {
                    Signal::Carrier { .. } => (a, off),
                    Signal::Wfm { tone_hz, pilot, .. } => {
                        let m = 0.9 * (2.0 * PI * tone_hz * t).sin() + if *pilot { 0.1 * (2.0 * PI * 19_000.0 * t).sin() } else { 0.0 };
                        (a, off + 75_000.0 * m)
                    }
                    Signal::Nfm { tone_hz, .. } => (a, off + 5_000.0 * (2.0 * PI * tone_hz * t).sin()),
                    Signal::Am { tone_hz, .. } => (a * (1.0 + 0.5 * (2.0 * PI * tone_hz * t).sin() as f32), off),
                };
                self.phases[i] = (self.phases[i] + 2.0 * PI * inst / self.rate) % (2.0 * PI);
                *s += Complex32::new(self.phases[i].cos() as f32, self.phases[i].sin() as f32) * amp;
            }
        }
        for s in out.iter_mut() { *s += Complex32::new(self.gauss(), self.gauss()) * self.noise; }
        self.t += n as u64;
        out
    }
}
