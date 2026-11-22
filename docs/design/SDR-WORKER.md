# SDR worker and Signal lab (Phase 4)

Status: implemented on branch `phase-4-sdr`; tested with an RTL-SDR Blog V4 on macOS 26.5.2 arm64. Decision record: [ADR-004](../decisions/ADR-004-sdr-integration.md).

## Shape

```text
React Signal lab ──invoke sdr_*──▶ Rust core (SdrService) ──stdin JSON lines──▶ SDR worker process
        ▲                               │  validates every line                 (squawk --squawk-sdr-worker)
        └──── "sdr-event" (Tauri) ◀─────┘◀──────────── stdout JSON lines ───────┘
                                                                                  reader thread ─▶ bounded queue ─▶ DSP loop
                                                                                  (SoapySDR RX)    (48 buffers)     (FFT, demod, WAV)
```

- **One executable, two roles.** The worker is the Squawk binary started with `--squawk-sdr-worker`, so there is nothing extra to ship or sign. SoapySDR and its driver modules are loaded only in the worker, never in the core process. A driver crash, hang or memory fault ends the worker, not the app.
- **Scrubbed start.** The core clears the environment (only `PATH=/usr/bin:/bin:/usr/sbin:/sbin` and the three SoapySDR variables pass, so `DYLD_*` and `LD_*` are dropped), sets the working directory to `/`, and discards stderr. Drivers log the device serial on stderr; it never reaches Squawk.
- **Discovery** runs in a short-lived worker: `list`, `quit`, a 10 s deadline. Enumeration opens nothing.

## Receive-only by construction

- `sdr/soapy.rs` loads `libSoapySDR` at run time (`libloading`, `RTLD_NOW | RTLD_GLOBAL`; modules resolve SoapySDR's symbols globally) and resolves only these: enumerate, make/unmake, set sample rate, set frequency (+ correction), gain mode/value/range, list sample rates, set up/activate/read/deactivate/close an **RX** stream, last error.
- The direction argument is the constant `RX`. No TX stream exists, and `writeSetting`, `writeRegister`, `writeI2C`, sensor writes and similar functions are never resolved. Bias-tee, direct sampling and EEPROM therefore cannot be changed, and `rtl_eeprom`, `rtl_biast` and `rtl_tcp` are never run.
- Tests enforce this:
  - `soapy::tests::this_binding_can_only_receive` scans the binding;
  - `lib.rs` `sdr_code_cannot_transmit_or_change_device_settings` scans the whole `sdr/` module;
  - the command allowlist requires every `sdr_*` command in `RECEIVE_ONLY` with a reason;
  - `tests/sdr-ui.test.ts` checks the UI code.
- Development builds may point at another library with `SQUAWK_SOAPY_LIB`; release builds load only `/opt/homebrew/lib`, `/usr/local/lib` (macOS) or the system library path (Linux).

## Worker protocol (`sdr/worker.rs`, protocol 1)

Requests (strict, unknown fields refused): `list`, `start {params}`, `tune {hz}`, `gain {db|null}`, `demod {mode, offsetHz, deemphasisUs}`, `record {path|null}`, `stop`, `quit`. End of input stops the session and exits.

Start parameters:
- `rateHz` ∈ {0.96, 1.2, 1.92, 2.4} MS/s (multiples of 240 kHz, so all decimation is integer);
- `centerHz` from 0.1 to 2200 MHz;
- `gainDb` from 0 to 60, or automatic;
- `ppm` within ±200;
- `fps` from 1 to 30.

Events:
- `hello {protocol}`;
- `devices`;
- `status {state, kind, label, rateHz, centerHz, gainDb, gainRange, mode, offsetHz}`;
- `spectrum {seq, centerHz, rateHz, minDb, rangeDb, bins}`: 1024 quantised bins, base64;
- `audio {seq, rate: 48000, pcm, levelDbfs}`: 16-bit little-endian mono, base64, about 40 ms per chunk;
- `stats {samplesPerSec, expectedPerSec, totalSamples, overflows, droppedBuffers, timeouts, cpuPct, frameMs, queue, pilotDb, levelDbfs}`;
- `recording {state, path, seconds, bytes, reason}`;
- `error {code, message}`.

The core (`sdr/service.rs`) treats every line as untrusted:
- **Parsing and size limits:** strict serde parsing with `deny_unknown_fields`; a 256 KB line cap; `hello` must come first.
- **Status and frame contents:** status must match the session's requested kind and rate; spectrum frames must decode to exactly 1024 bins; audio must be 48 kHz with at most 1 s per chunk; numbers must be finite; text must be bounded and free of control characters.
- **Recording paths:** must be `.wav` files directly inside the recordings folder. The UI is only ever told the file name.
- **On a bad line:** the core stops the session with `SDR_PROTOCOL` and kills the worker.

## LIVE, decided by the core

The UI shows **LIVE** only when the core's status says `live: true`. The core sets it only when:
- the session is a hardware session (from the request, not the worker's claim);
- its state is `streaming`;
- the latest statistics show at least 90 % of the requested sample rate.

`samplesPerSec` is measured over the last 3 s since the device opened. Receivers deliver samples in USB buffers: the RTL-SDR's are 131 072 samples, 137 ms at 0.96 MS/s, which makes 1-second windows noisy. The simulator is always **SIMULATED**: an amber badge, an amber overlay on the spectrum, and a "Start simulator" button. A stopped, lost or failed session freezes the display with a label saying so and dims the last session's figures.

## Pipeline and failure handling (`sdr/engine.rs`)

- **Reader thread:** owns the receiver and only reads (16 384 samples per read, 250 ms timeout). It pushes buffers into a 48-buffer queue with `try_send`. If the queue is full, the buffer is dropped and counted (`droppedBuffers`), so a slow UI or DSP never back-pressures the device.
- **DSP loop:**
  - spectrum: 2048-point Hann FFT, averaged, about 20 fps, auto floor;
  - demodulation:
    - channel NCO, then FIR decimation to 240 kHz;
    - WFM (75 kHz deviation, 50/75 µs de-emphasis), NFM (5 kHz) or AM (envelope, DC removal, AGC);
    - FIR decimation to 48 kHz;
  - WAV recording;
  - once-a-second statistics.
- **Stereo pilot metric:** for WFM, `pilotDb` compares the 19 kHz pilot with the empty 17/21 kHz guard band. A value of 15 dB or more is objective evidence that the demodulator recovers the broadcast multiplex.
- **Receiver lost:** 8 consecutive read timeouts (2 s) or a read error means `SDR_LOST`. A **watchdog** in the DSP loop also ends the session after 3 s without samples, in case a driver never returns from a read. The reader is given 2 s to finish; after that it is left behind (`SDR_DRIVER_STUCK`) and the worker exits or is killed by the core, which frees the device.
- **Stopping:** `stop` is idempotent. The core asks the worker to stop and quit, waits 2 s, then kills it. On the RTL-SDR, stop took 24–324 ms.
- **States:** "streaming" is reported only after the device has opened; controls sent while it opens report "starting".
- **No automatic restart.** After a loss or error the user presses Start again, and the core first cleans up the ended worker.

## Recording

The user starts and stops a recording explicitly, and only when a demodulator is on (the recording is the audio you hear).
- **Where:** the core chooses `<app data>/recordings/squawk-<UTC timestamp>-<listen kHz>.wav`, in a 0700 folder. Files are created with `create_new`, so a recording never overwrites anything.
- **Limits:** 2 hours.
- **On loss or stop:** the header is finalised when the session is lost or stopped.

## Tuning UX

- **Default receiver:** the Signal lab finds receivers when it opens and selects the first hardware receiver.
- **Listening offset:** you type a listening frequency, and Squawk places the centre one eighth of the sample rate below it, which keeps the station away from the RTL-SDR's DC spike. Tuning within the displayed span only moves the demodulator.
- **Click-to-tune:** clicking the spectrum or waterfall tunes there, snapping to 100 kHz for WFM, 2.5 kHz for NFM and 5 kHz for AM. If the typed frequency differs from the one being heard, the Tune button lights up with a hint.
- **Presets:** stored in the local database (migration 0005). They have no transmit fields, and the schema refuses unknown modes and rates.
- **Save as receive-only channel:** adds a channel with `txMHz: null` to the open profile. Squawk never derives a transmit setting from an observed signal.

## Privacy

- **Device serial:** the driver's label contains the serial ("… :: <serial>"). Squawk shows manufacturer and product only, drops any field containing the serial, and discards the worker's stderr.
- **Station frequencies:** these reveal where a receiver is. Hardware tests print measurements without frequencies; full details go to a local file only when `SQUAWK_SDR_REPORT` is set. Committed evidence blurs every element the page marks `data-private`.

## Not in scope (Phase 4)

- Digital decoders (DMR, P25, ADS-B, APRS, RDS).
- IQ recording.
- Rates other than the four multiples of 240 kHz.
- Several receivers at once.
- Windows and Linux receivers: the code path exists for Linux but is untested; Windows reports "not supported" and offers the simulator.
- SDR++ as a companion: not run, owner decision (2026-11-22); see ADR-004.
