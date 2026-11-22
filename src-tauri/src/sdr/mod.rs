//! Software-defined radio, receive only (Phase 4, ADR-004).
//!
//! * `soapy` — SoapySDR loaded at run time; resolves receive functions only.
//! * `dsp` — spectrum, channel filter, decimation, WFM/NFM/AM demodulation (48 kHz audio).
//! * `sim` — a synthetic receiver for tests and demos (always labelled SIMULATED).
//! * `engine` — reader thread + bounded queue + DSP loop; counts drops and overflows.
//! * `worker` — the separate process the core supervises (`--squawk-sdr-worker`).
//! * `service` — the core side: starts the worker, validates its output, decides LIVE.
//!
//! Nothing here can transmit: there is no TX stream, no device-setting writes, and the
//! rtl-sdr utilities (EEPROM, bias-tee) are never executed.

pub mod dsp;
pub mod engine;
pub mod sim;
#[cfg(unix)]
pub mod soapy;
#[cfg(not(unix))]
#[path = "soapy_unsupported.rs"]
pub mod soapy;
pub mod service;
pub mod worker;
#[cfg(test)]
mod hardware_tests;
