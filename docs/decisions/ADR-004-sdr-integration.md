# ADR-004 — SDR integration mode (SDR++ companion vs SoapySDR backend)

- **Status:** **Accepted (Phase 4, 2026-11-22)**: native SoapySDR receive-only worker, measured on an RTL-SDR Blog V4 (see "Phase 4 decision" below). SDR++ was not run (owner decision).
- **Date:** 2026-11-19 (provisional), 2026-11-22 (accepted)
- **Roadmap decision:** D-004, "SDR++ managed companion process vs new SoapySDR DSP backend"
- **Evidence:** [docs/evidence/phase-0/spikes/sdrpp-soapysdr.md](../evidence/phase-0/spikes/sdrpp-soapysdr.md)
- **Versions observed:** SoapySDR 0.9.0 (Homebrew), SoapyRTLSDR 0.3.4, librtlsdr 2.0.3, libusb 1.0.30. SDR++ nightly `sdrpp_macos_arm.zip` SHA-256 `7b5147c3ffc693493d894ec0bc9a63b94757ff6384e79bc28bd342be58a2d37b` (bundle version 1.3.2; closest master commit `bad387c032d7299b6927a0c462cf98eaedaba835`, which is inferred, not recorded)

## Context

Signal Lab needs a receive-only device manager, live FFT/waterfall in the React UI, demodulated audio, and saved presets. Data must be honestly labelled real or simulated. There is no transmit in Phase 4.

## Options considered

1. **SDR++ as a managed companion process**: launch it, control it via `rigctl_server` (localhost:4532), receive audio via `network_sink`, or receive IQ via server mode.
2. **Native SoapySDR backend** in a Squawk worker (Rust via the `soapysdr` crate, BSL-1.0 OR Apache-2.0, or a small C/C++ helper). Squawk does its own FFT/demod and streams spectrum frames to the UI.
3. **rtl-sdr tools directly** (`rtl_sdr`/`rtl_tcp`/`rtl_fm`): single-vendor, minimal.

## Observed evidence

- SoapySDR runs on this Mac: `SoapySDRUtil --info` lists the module `librtlsdrSupport.so (0.3.4)` and factory `rtlsdr`. `--find` gives "No devices found!" with **exit 1** (that means zero devices, not an error). `--check=rtlsdr` gives PRESENT. The Python bindings enumerate `[]`. `rtl_test -t` gives "No supported devices found." with exit 1.
- SDR++ macOS nightly: ad-hoc signed, no Team ID, **Gatekeeper rejects it** (`spctl: rejected`). 31 plugins, but **no `soapy_source`** in the macOS bundle. The `nightly` tag is rolling, so artifacts can't be pinned except by hash. Execution was blocked by this session's permission policy and was not attempted any other way.
- SDR++ control surfaces (source): server mode defaults to **`--addr 0.0.0.0` port 5259 with no authentication**; `rigctl_server` defaults to localhost:4532 with freq/mode/VFO/recorder/start/stop commands and **no PTT**; `network_sink` sends audio by UDP/TCP to localhost:7355; `discord_integration` (Rich Presence) ships in the bundle but is off by default. There is no embeddable waterfall API; the UI is ImGui/GLFW.
- Hazardous rtl-sdr tools: `rtl_eeprom` (EEPROM rewrite), `rtl_biast` (antenna-port DC power), `rtl_tcp` (network listener).

## Phase 4 decision (2026-11-22, accepted)

**Hardware:** RTL-SDR Blog V4 (RTL2832U + Rafael Micro R828D), with antenna, on a MacBook (Apple Silicon), macOS 26.5.2. Software: SoapySDR 0.9.0, SoapyRTLSDR 0.3.4, librtlsdr 2.0.3, libusb 1.0.30 (Homebrew).

**SDR++ proof of concept: not run.** On 2026-11-22 the owner chose "Skip SDR++" when asked. The Phase 0 findings already ruled it out as the primary path:
- the macOS nightly is ad-hoc signed and rejected by Gatekeeper, with no pinnable release artifact;
- its server mode defaults to `0.0.0.0` with no authentication;
- it has no embeddable waterfall API (ImGui window only);
- the macOS bundle has no SoapySDR source.

The brief asked for both architectures to be measured; this deviation is recorded here and in the Phase 4 report.

**Native spike (same day):** a small Rust program loaded SoapySDR at run time and streamed from the V4.
- Loading driver modules requires opening `libSoapySDR` with `RTLD_GLOBAL`; otherwise the module's symbols are not found.
- It streamed without overflows or timeouts at 2.048 MS/s.
- FFT plus full-rate WFM took about 2–3 % of one core in a release build.
- The 19 kHz stereo pilot of a local station was clearly visible after demodulation.

**Production pipeline measurements** (`src-tauri/src/sdr/hardware_tests.rs`; raw numbers in `docs/evidence/phase-4/hardware/`):

| Measurement | Result |
|---|---|
| Delivered sample rate, 8 s at each of 0.96 / 1.2 / 1.92 / 2.4 MS/s | within the ±1.6–3.6 % measurement resolution (one 131 072-sample USB buffer over the span) in every run; error 0.001–0.14 % except one 1.2 MS/s run at −2.35 % (another run: −0.05 %); every 3-s window ≥ 95 % of the requested rate |
| Overflows / dropped buffers / timeouts | 0 / 0 / 0 at every rate |
| Worker CPU, spectrum (2048-pt FFT, 20 fps) + WFM demodulation | 2.9 % (0.96 MS/s) to 6.6–7.0 % (2.4 MS/s) of one core (`opt-level 3` dev build) |
| DSP time per spectrum frame | at most 2.6 ms; typically 0.4–0.9 ms |
| Open → streaming / stop | 0.58–0.65 s (1.05 s once, the first open of a run) / 24–324 ms; 10 stop-reopen cycles OK, including after a physical unplug and replug |
| FM broadcast, the 3 strongest stations from a band scan | 33–36 dB above the noise floor; 19 kHz pilot 56–68 dB above the empty guard band (pass threshold 15 dB) |
| Apparent frequency error (FM discriminator DC) | −67, −194, −259 Hz (−0.7 to −2.6 ppm); the spread between stations shows the method's limit, consistent with the V4's 1 ppm TCXO |
| LIVE through the real worker process | LIVE 2.1 s after Start; LIVE cleared on stop |
| Physical USB unplug while streaming and recording | `SDR_LOST` 2.0 s after the last frame; recording finalised; stop 24 ms; nothing left running |
| Owner check in the desktop app | green LIVE, moving waterfall, station audio from the speakers (2026-11-22) |

**Decision.** Option 2 is accepted as the Phase 4 architecture.
- **Receive-only binding:** SoapySDR is loaded at run time by a small Rust binding that resolves receive functions only (no `soapysdr` crate, which would link SoapySDR into the core).
- **Processing:** Squawk's own DSP (`rustfft` + FIR decimation, WFM/NFM/AM to 48 kHz) runs in a worker process that is the Squawk executable itself (`--squawk-sdr-worker`).
- **Core role:** the core validates the worker's output and alone decides LIVE.

Design: [`docs/design/SDR-WORKER.md`](../design/SDR-WORKER.md).

## Decision (provisional, Phase 0; superseded by the Phase 4 decision above)

- **Primary path: option 2, a native SoapySDR receive-only worker.** It gives true device discovery (`SoapySDR::Device::enumerate`), a vendor-neutral API, permissive licences (BSL-1.0 core; module licences vary, e.g. SoapyRTLSDR MIT, librtlsdr GPL-2.0-or-later), and spectrum data Squawk computes and labels itself. Discovery maps to the adapter contract's `discover()`. TX APIs (`SOAPY_SDR_TX` streams) are never opened: the worker only creates RX streams, and a test must assert that.
- **SDR++ stays an optional, user-installed companion (option 1) for power users only.** If Squawk ever launches it:
  - always pass `--addr 127.0.0.1` (never the `0.0.0.0` default) and a Squawk-owned `--root`;
  - keep `discord_integration` disabled;
  - talk only over localhost `rigctl` with an allowlisted command subset (`f/F/m/M/\start/\stop/\dump_state`);
  - never claim SDR++ data is shown "inside" Squawk.
- Option 3 is not chosen as an architecture, but rtl-sdr remains the first target hardware family via SoapyRTLSDR.
- Squawk must never invoke `rtl_eeprom` or `rtl_biast`. Bias-tee control, if ever offered, gets its own explicit approval.

## Licence notes

SoapySDR BSL-1.0; SoapyRTLSDR MIT; librtlsdr GPL-2.0-or-later; libusb LGPL-2.1-or-later; SDR++ GPL-3.0 (with sub-component licences, e.g. bundled vendor SDK dylibs). The SDRplay API, if present, is proprietary, so a bundle audit is needed before redistributing SDR++. The `soapysdr` crate is BSL-1.0 OR Apache-2.0. All are compatible with a GPL-3.0-only Squawk; notices are required when bundled.

## Portability notes

- **macOS:** Homebrew formulae available (arm64 bottles verified installed). Note that installing `soapysdr` pulled `python@3.15` and relinked `python3`; the spike reverted this, and onboarding must warn about it.
- **Linux:** distro packages; udev rules for RTL2832U (must not use MODE 666); the `dvb_usb_rtl28xxu` kernel driver conflict needs blacklisting guidance.
- **Windows:** Zadig/WinUSB driver replacement for RTL-SDR, PothosSDR or vcpkg builds; untested.

## Risks

- DSP performance and backpressure in a new worker (FFT off the main thread; dropped-sample accounting).
- Driver install friction on Windows/Linux.
- Module-version skew (modules0.9 ABI path).
- SDR++ unsigned binaries and network-exposed defaults.

## Still unknown or not tested after Phase 4

- **Sleep and wake** while streaming: not tested physically. The 3-second watchdog and the stuck-driver handling are tested with the simulator.
- **Machines without SoapySDR:** the "not installed" path is exercised only through the stub, not on a machine without SoapySDR.
- **Other receivers** (Airspy, HackRF, SDRplay): not tested. HF direct sampling and the V4's HF upconverter: not used.
- **Linux and Windows:** not tested (udev rules, the `dvb_usb_rtl28xxu` conflict, Zadig).
- **Release packaging:** a hardened-runtime, notarised macOS build must be allowed to load Homebrew's unsigned `libSoapySDR` (`com.apple.security.cs.disable-library-validation`), or Squawk must ship signed copies with their licence notices. Not decided.
- **Audio output:** headphone and speaker routing beyond the browser default; macOS asks for no permission to play audio.

## Unknowns at Phase 0 (historical)

- Any real device: enumeration fields, sample rates, gain ranges, streaming stability, sleep/disconnect, permissions, CPU/RAM.
- The `soapysdr` crate build.
- SDR++ execution and headless behaviour.
- Audio output path and OS microphone/audio permissions.
- Windows/Linux.
