# Phase 4 evidence: Signal lab (receive-only SDR)

Hardware: RTL-SDR Blog V4 (RTL2832U + Rafael Micro R828D) with its stock antenna, on a MacBook (Apple Silicon), macOS 26.5.2 arm64. Software: SoapySDR 0.9.0, SoapyRTLSDR 0.3.4, librtlsdr 2.0.3, libusb 1.0.30 (Homebrew). Date: 2026-11-22.

**Privacy.** The device serial and every station frequency are withheld from this folder. Station frequencies, and the listening frequency, together reveal where the receiver is. Unredacted copies were kept on the test computer in `local-only/`, which git ignores.

| File | What it shows |
|---|---|
| [`test-run.txt`](test-run.txt) | Full verification run: typecheck, vitest, web build, clippy, cargo build, Rust unit tests, end-to-end tests (real CHIRP, real QDMR, real SDR worker process with the simulated receiver), Python worker tests |
| [`hardware/hardware-log.md`](hardware/hardware-log.md) | Output of the physical receiver tests: discovery, stream stability at 4 rates, FM band scan with stereo-pilot check, LIVE through the worker process, physical unplug, replug and reopen. Also the owner's check in the desktop app |
| [`hardware/hardware-report.json`](hardware/hardware-report.json) | The same measurements as data (frequencies removed) |
| [`captures/discovery-rtl-sdr-blog-v4.json`](captures/discovery-rtl-sdr-blog-v4.json) | What the real worker reports for the V4 (no serial) |
| [`captures/simulated-session.jsonl`](captures/simulated-session.jsonl), [`captures/simulated-receiver-lost.jsonl`](captures/simulated-receiver-lost.jsonl) | Event streams from the real Squawk executable running as the worker with the simulated receiver (audio events left out). These drive the simulated screenshots |
| [`screenshots/`](screenshots/) | The Signal lab, rendered in Chrome with the native IPC mocked; every image is labelled as an evidence render. Events are replayed from recorded worker sessions |
| [`harness/phase4-screenshots.mjs`](harness/phase4-screenshots.mjs) | The screenshot harness (playwright-core with the system Chrome) |

## Screenshots

| Image | Source of the data |
|---|---|
| `p4-01-browser-preview.png` | Browser preview (no native shell): no receiver and no spectrum, so nothing can be mistaken for received data |
| `p4-02-signal-lab-ready.png` | Receiver list recorded from the real worker with the V4 attached; the V4 is selected by default |
| `p4-03-simulated-streaming.png` | Simulated-receiver session through the real worker: amber SIMULATED badge and overlay, stereo pilot detected on the synthetic station |
| `p4-04-hardware-live-frequencies-hidden.png` | **Real V4 session** through the real worker (recorded by `hardware_sdr_5`): LIVE, 2.400 MS/s, 0 overflows and 0 drops, a real FM station with its 19 kHz pilot detected. Every frequency on the page is blurred |
| `p4-05-receiver-lost.png` | Simulated disconnect through the real worker: RECEIVER LOST, display frozen and labelled, last-session figures dimmed, recording finalised |
| `p4-06-preset-and-rx-channel.png`, `p4-07-library-rx-only-channel.png` | Saving a preset and a receive-only channel; the channel appears in the library as "RX only" with no transmit frequency |

The real desktop window was checked by the owner rather than screenshotted (see the end of the hardware log).

## Reproducing

```bash
cd src-tauri && cargo build                       # the app binary is also the SDR worker
cargo test --lib sdr                              # DSP, simulator, engine, worker, core supervisor (no hardware)
cargo test --lib integration_sdr -- --ignored     # real worker process, simulated receiver
# With a receiver and antenna attached (receive only; gain fixed at 40 dB):
cargo test --lib -- --ignored --test-threads 1 --nocapture hardware_sdr_1 hardware_sdr_2 hardware_sdr_3 hardware_sdr_4 hardware_sdr_5
# Needs a person to pull the USB cable when the test prints STREAMING:
cargo test --lib -- --ignored --nocapture hardware_sdr_6
```

Set `SQUAWK_SDR_REPORT=<file>` to also write full, unredacted details, frequencies included, to a local file.
