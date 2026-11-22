# Phase 4 report: Signal lab (receive-only SDR)

- **Branch:** `phase-4-sdr` (from `main` after the Phase 3 merge). **Accepted by you 2026-11-22 (decisions as recommended); merged.** Next, at your choice: the supervised radio test (Phase 1 physical gate), then Phase 5.
- **Date:** 2026-11-22 · **Machine:** macOS 26.5.2 arm64
- **Receiver:** RTL-SDR Blog V4 (RTL2832U + Rafael Micro R828D) with its stock antenna
- **Drivers:** SoapySDR 0.9.0, SoapyRTLSDR 0.3.4, librtlsdr 2.0.3 (Homebrew, installed in Phase 0)

## Verdict

Squawk now listens. The Signal lab finds your RTL-SDR and shows a live spectrum and waterfall. It plays broadcast FM, narrowband FM or AM audio, records it on request, and saves listening presets or receive-only channels.

- **It cannot transmit.** The receiver code only knows how to receive: no transmit stream, and no access to settings such as bias-tee power or the EEPROM. Tests fail if any of that appears.
- **LIVE means live.** Only Squawk's core can show LIVE, and only for a real receiver whose samples arrive at the requested rate. The simulator is labelled SIMULATED everywhere.
- **It held up on your hardware:**
  - 0 overflows, 0 dropped buffers and 0 timeouts at every sample rate;
  - real FM stations demodulated, proven by their 19 kHz stereo pilot (56–68 dB, pass mark 15 dB);
  - about 7 % of one CPU core at the highest rate;
  - a pulled USB cable reported within 2 seconds, with the recording saved and nothing left hanging;
  - you saw LIVE and heard a station in the real app.
- **Not done:**
  - the SDR++ comparison (you chose to skip it);
  - sleep/wake with the receiver attached;
  - Windows and Linux.

## Acceptance checklist (docs/prompts/PHASE-4.md)

| Brief item | Status |
|---|---|
| 1. Proof of concept with SDR++ and with SoapySDR + native DSP; choose from measurements | **Partly.** SoapySDR + native DSP measured and chosen (ADR-004, accepted). SDR++ **not run**, by your decision ("Skip SDR++"). Phase 0 had already found its macOS build unsigned and rejected by Gatekeeper, with an open-by-default network server and no way to embed its waterfall |
| 2. Discovery with driver state, rate, tuning, gain, streaming, loss/buffer metrics, safe cancellation | **PASS** on macOS with the V4 |
| 3. FFT + waterfall, audio demodulation, recording with explicit controls; LIVE only for verified samples | **PASS** |
| 4. Save receive-only channels and presets; never a transmit setting | **PASS** |
| 5. Disconnect/reconnect, missing device/driver, overload/backpressure, signal accuracy, package integrity | Disconnect/reconnect **PASS (physical)**. Overload and accuracy **PASS**. Missing device **PASS**; missing SoapySDR implemented but **NOT TESTED**. Sleep/wake **NOT TESTED** physically (simulated stall tested). Package integrity **partial** (see open issues) |
| 6. Unsupported decoders clearly scoped | **PASS**: WFM/NFM/AM only; no digital or encrypted decoding offered or claimed |
| Acceptance: live FFT/waterfall and audio on tested hardware, controlled stop/cleanup, stable performance, no transmit path, licensed attribution | **PASS** (macOS) |
| Test macOS first; record Windows/Linux follow-ups | macOS done. Windows/Linux recorded as follow-ups |

Full gate table with evidence links: `docs/TEST-MATRIX.md`, "Phase 4 acceptance".

## What the evidence shows (real numbers, your V4)

| Check | Result |
|---|---|
| Delivered sample rate, 8 s each at 0.96 / 1.2 / 1.92 / 2.4 MS/s | Within measurement resolution every time (0.001–0.14 % off, one 1.2 MS/s run −2.35 % against ±3 % resolution). Every 3-second window ≥ 95 % of the rate |
| Overflows / dropped buffers / timeouts | 0 / 0 / 0, in every run and over a 5-minute continuous stream |
| CPU of the receiver process (spectrum + FM demodulation) | 2.9 % at 0.96 MS/s up to 6.6–7.0 % at 2.4 MS/s, of one core |
| Open / stop | about 0.6 s / 24–324 ms; 10 stop-and-reopen cycles, half of them after unplugging and replugging |
| FM band scan, 3 strongest stations | 33–36 dB above the noise; stereo pilot 56–68 dB |
| Frequency error (estimated) | −0.7 to −2.6 ppm; the method is only good to roughly ±1–2 ppm here, consistent with the V4's 1 ppm reference |
| LIVE through the real worker process | after 2.1 s; cleared on stop |
| USB cable pulled mid-stream | "receiver lost" 2.0 s after the last frame; 28.9 s recording saved; stop 24 ms |
| Your check in the desktop app | LIVE, moving waterfall, clear station audio |

Station frequencies are withheld from everything committed, because the set of stations you can receive reveals where you are. Unredacted copies stay in `docs/evidence/phase-4/local-only/`, which git ignores.

## What I found and changed during testing

1. **Pulling the cable wasn't caught at first, but only because of my test's timing.** Two runs ended (after 3 and then 5 minutes) before you'd had a chance to pull the cable. A per-second trail of the second run showed the receiver streaming normally the whole time, so nothing was missed. With a 25-minute window, the third run passed. I also added a watchdog: if a driver ever stops delivering without returning an error, the session ends after 3 seconds anyway, and Squawk never waits forever on a stuck driver. This is tested with a simulated frozen driver.
2. **"Streaming" was reported too early.** It appeared before the device had finished opening, whenever a setting changed during start-up. It now reports "starting" until samples flow.
3. **The rate meter was jumpy at low rates.** The RTL-SDR delivers samples in 131 072-sample USB chunks, so 1-second readings at 0.96 MS/s could dip below the LIVE threshold. Squawk now measures over 3 seconds from the moment the device opens.
4. **Your first try in the app played the simulator.** The receiver picker defaulted to the simulator, whose test station beeps, so you heard static and a beep. The Signal lab now searches for receivers when it opens and picks your RTL-SDR. The simulator has to be chosen, and its button says "Start simulator".
5. **Retuning wasn't obvious.** A typed frequency took effect only after Enter. The Tune button now lights up, with a hint, whenever the typed frequency differs from the one you're hearing.
6. **The driver prints the device serial.** SoapyRTLSDR puts the serial in the device name and logs it. Squawk shows only the maker and product ("RTLSDRBlog Blog V4"), drops any field containing the serial, and discards the driver's log output.
7. **Stop after a lost receiver raised a needless error.** Stopping is now idempotent.

## Decisions I made without asking (accepted by you as recommended, 2026-11-22)

- **Architecture: a receiver process that is Squawk itself** (`squawk --squawk-sdr-worker`), loading SoapySDR at run time. Nothing extra to ship or sign, and a driver crash can't take the app down.
- **Sample rates:** limited to 0.96, 1.2, 1.92 and 2.4 MS/s (multiples of 240 kHz, so the DSP stays exact and cheap). The familiar 2.048 MS/s is not offered.
- **Listening offset:** Squawk tunes one eighth of the sample rate below the station, to keep it clear of the RTL-SDR's centre spike.
- **No automatic restart** after a lost receiver; you press Start again.
- **Recordings:** demodulated audio only (WAV, 48 kHz mono) in the app's own `recordings` folder, never overwritten, 2-hour cap. The file name includes the listening frequency in kHz; that stays on your computer. There is no IQ recording.
- **Test gain:** hardware tests use a fixed 40 dB gain.
- **Privacy:** committed evidence leaves out station frequencies, and the hardware screenshot is blurred where frequencies appear.
- **Dev build speed:** development builds compile Squawk's DSP with full optimisation, so the receiver keeps up in `npm run desktop` too.

## Commands

```bash
npm ci && npm run check && npm run test && npm run build
cd src-tauri && cargo build && cargo clippy --all-targets && cargo test --lib
cargo test --lib integration -- --ignored --skip coverage --skip agent_   # real CHIRP, QDMR and SDR worker process
# Hardware (receiver + antenna attached; receive only):
cargo test --lib -- --ignored --test-threads 1 --nocapture hardware_sdr_1 hardware_sdr_2 hardware_sdr_3 hardware_sdr_4 hardware_sdr_5
cargo test --lib -- --ignored --nocapture hardware_sdr_6                  # pull the USB cable when it says STREAMING
npm run desktop                                                           # Signal lab in the real app
```

Latest full run: `docs/evidence/phase-4/test-run.txt`. Hardware output: `docs/evidence/phase-4/hardware/hardware-log.md`.

## Screenshots (`docs/evidence/phase-4/screenshots/`)

These are browser renders with the app's native connection mocked, replaying event streams recorded from the real receiver process. Each image carries a label saying so. The real window was checked by you, not screenshotted.

| Image | Shows |
|---|---|
| `p4-01-browser-preview.png` | Browser preview: no receiver and no fake spectrum |
| `p4-02-signal-lab-ready.png` | Your V4 found and selected (receiver list from the real worker) |
| `p4-03-simulated-streaming.png` | Simulator running: amber SIMULATED badge and overlay |
| `p4-04-hardware-live-frequencies-hidden.png` | **Your V4, live:** a real FM station, 2.400 MS/s, 0 overflows, stereo pilot detected; frequencies blurred |
| `p4-05-receiver-lost.png` | Receiver lost (simulated): frozen and labelled display, recording saved |
| `p4-06-preset-and-rx-channel.png`, `p4-07-library-rx-only-channel.png` | Preset saved; channel added as RX only, with no transmit frequency |

## Changes on this Mac (outside the repo)

- **Nothing installed.** SoapySDR and its driver were already installed in Phase 0.
- **No recordings left behind.** Hardware tests recorded into temporary folders, which were removed. If you pressed Record in the app, files are in Squawk's app-data `recordings` folder.
- **Your database:** the Squawk database now has schema version 5 (`sdr_presets`), applied when the app opened.
- **Nothing left running:** the Vite dev server and the desktop app I started for your check were both stopped at the end of the session. Ollama was not used in Phase 4.

## Open issues

1. **SDR++ comparison not run** (your decision). ADR-004 records why the native path was chosen anyway.
2. **Sleep/wake** with the receiver streaming is not physically tested. The stall watchdog covers a driver that stops, but nobody has watched what macOS does on wake.
3. **No-SoapySDR path:** the "SoapySDR not installed" message has not been tested on a machine without it.
4. **Release packaging:** a signed, notarised Squawk would refuse to load Homebrew's unsigned SoapySDR unless it gets a library-validation exception, or ships signed copies with their licences. This needs a decision before any release.
5. **Windows and Linux:** not tested. The Linux code path exists. Windows has no SoapySDR loader yet and offers only the simulator.
6. **Measurement limits:** the frequency-error estimate is coarse (about ±1–2 ppm), and delivered-rate checks are limited by USB buffering (±1.6–3.6 % over 8 s).
7. **Not built yet:** audio output-device choice (uses the system default), waterfall zoom, and IQ recording.
8. **Carried over:** Phase 1/2 physical radio gates are still BLOCKED (no programming cable or DMR radio); the Phase 3 "final answer step" improvement is still optional.

## Next step

**Phase 5, Community** (`docs/prompts/PHASE-5.md`):
- a compatibility lab with reproducible device tests (your V4 run would be its first SDR entry);
- contributor workflows and an adapter devkit;
- release preparation, which is where open issue 4, signing and library loading, gets decided.

Before a public beta, the Phase 1/2 radio gates still need a real radio and programming cable.
