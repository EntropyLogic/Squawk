# CODEX BRIEF — PHASE 4: SDR Signal Lab

**Prerequisite:** Phase 0 SDR research, stable core. **Objective:** actual receive-only SDR spectrum/waterfall and audio in Squawk.

1. Run proof-of-concept with SDR++ as managed external process (separately controlled) and with SoapySDR + native sample/DSP worker. Measure API suitability, CPU use, waterfall latency, OS packaging and license obligations; choose architecture from measurements, not assumptions.
2. Add SDR receiver discovery with accurate driver/permissions state, sample rate, tuning, gain, sample streaming, loss/buffer metrics and safe cancellation.
3. Implement native spectrum FFT + waterfall if needed, audio demodulation and recording with explicit user controls. Ensure UI labels **live** only when receiving verified samples.
4. Add library bookmarks/save receive-only channel and SDR presets; never generate a transmit setting from passive observations.
5. Add tested disconnect/reconnect, sleep, missing device/driver, overload/CPU backpressure, signal accuracy and package integrity handling.
6. Keep unsupported decoders clearly scoped; no illegal/deceptive claims about decoding encrypted or unavailable services.

**Acceptance:** tested SDR hardware shows genuine live FFT/waterfall and audio, controlled stop/cleanup, stable performance, no RF transmit path, and clear licensed attribution. Test macOS first, record Windows/Linux follow-ups.

Branch `phase-4-sdr`.
