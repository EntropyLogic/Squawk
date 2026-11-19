# ADR-004 — SDR integration mode (SDR++ companion vs SoapySDR backend)

- **Status:** Provisional. Phase 0 discovery spike done without hardware; Phase 4 signal tests pending.
- **Date:** 2026-11-19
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

## Decision (provisional)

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

## Unknowns / not tested

- Any real device: enumeration fields, sample rates, gain ranges, streaming stability, sleep/disconnect, permissions, CPU/RAM.
- The `soapysdr` crate build.
- SDR++ execution and headless behaviour.
- Audio output path and OS microphone/audio permissions.
- Windows/Linux.
