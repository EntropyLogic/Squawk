# SDR++ / SoapySDR receiver integration research

Upstream: https://github.com/AlexandreRouma/SDRPlusPlus (GPL-3.0) and https://github.com/pothosware/SoapySDR (BSL-1.0). **No live RF sampling or transmission in this starter.**

Phase 0 spike result ([evidence](../../docs/evidence/phase-0/spikes/sdrpp-soapysdr.md), [ADR-004](../../docs/decisions/ADR-004-sdr-integration.md)): the primary path is a **native SoapySDR receive-only worker**. SDR++ is an optional user-installed companion.

- SoapySDR 0.9.0 + SoapyRTLSDR 0.3.4 + librtlsdr 2.0.3 run on macOS arm64. With no hardware, `SoapySDRUtil --find` → "No devices found!" (exit 1, meaning zero devices).
- SDR++'s macOS nightly is ad-hoc signed and rejected by Gatekeeper. Its server mode defaults to `0.0.0.0:5259` with no authentication; always pass `--addr 127.0.0.1` if it is ever launched. `rigctl_server` (localhost:4532) has no PTT command. Keep `discord_integration` disabled. There is no embeddable waterfall.
- Never run `rtl_eeprom` (rewrites dongle EEPROM) or `rtl_biast` (powers the antenna port). Never open SoapySDR TX streams.

`probe.py` reads the SDR++ bundle's Info.plist without executing it, and runs only `SoapySDRUtil --info` (no device enumeration).
