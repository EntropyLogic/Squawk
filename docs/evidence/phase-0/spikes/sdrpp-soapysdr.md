# Phase 0 spike evidence — SoapySDR / rtl-sdr discovery and SDR++ (receive-only)

- **Date:** 2026-11-19
- **Host:** macOS 26.5.2 arm64
- **SDR hardware attached:** none. "No devices found" is the expected and only observed discovery result.
- **Decision record:** [ADR-004](../../../decisions/ADR-004-sdr-integration.md)

## 1. Homebrew installs (authorized: `soapysdr`, `librtlsdr`; plus the plain formula `soapyrtlsdr`)

```text
$ brew info soapysdr    → soapysdr: stable 0.9.0 (bottled); License: BSL-1.0; Required (1): python@3.15
$ brew info librtlsdr   → librtlsdr: stable 2.0.3 (bottled); Aliases: rtl-sdr; License: GPL-2.0-or-later; Required: libusb
$ brew search soapy     → soapyhackrf soapyremote soapyrtlsdr soapysdr
$ brew info soapyrtlsdr → soapyrtlsdr: stable 0.3.4 (bottled); License: MIT; Required (2): librtlsdr, soapysdr
$ HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install soapysdr librtlsdr soapyrtlsdr
🍺 /opt/homebrew/Cellar/python@3.15/3.15.2: 3,995 files, 79.7MB
🍺 /opt/homebrew/Cellar/soapysdr/0.9.0: 41 files, 2.2MB
🍺 /opt/homebrew/Cellar/libusb/1.0.30: 23 files, 622.3KB
🍺 /opt/homebrew/Cellar/librtlsdr/2.0.3: 25 files, 632.8KB
🍺 /opt/homebrew/Cellar/soapyrtlsdr/0.3.4: 7 files, 154.2KB
```

| Formula | Version | License (brew) | Source URL (brew) |
|---|---|---|---|
| soapysdr | 0.9.0 | BSL-1.0 | github.com/pothosware/SoapySDR/archive/refs/tags/soapy-sdr-0.9.0.tar.gz |
| librtlsdr | 2.0.3 | GPL-2.0-or-later | github.com/steve-m/librtlsdr/archive/refs/tags/v2.0.3.tar.gz |
| soapyrtlsdr | 0.3.4 | MIT | github.com/pothosware/SoapyRTLSDR/archive/refs/tags/soapy-rtlsdr-0.3.4.tar.gz |
| libusb (dep) | 1.0.30 | LGPL-2.1-or-later | github.com/libusb/libusb/releases/download/v1.0.30/… |

### Side effect on the developer machine, found and reverted

Installing `soapysdr` pulled in `python@3.15`, and Homebrew relinked `/opt/homebrew/bin/python3` to 3.15.2 (`python3 --version` → `Python 3.15.2`). Before the spike it was 3.14.8. The spike restored the prior state:

```text
$ brew unlink python@3.15            # 500 symlinks removed
$ brew unlink python@3.14 && brew link python@3.14    # 521 symlinks created
$ python3 --version
Python 3.14.8
$ ls -la /opt/homebrew/bin/python3
/opt/homebrew/bin/python3 -> ../Cellar/python@3.14/3.14.8/bin/python3
```

`python@3.15` remains installed but unlinked; `soapysdr` references it via its opt path. A future `brew upgrade` may relink it. **Onboarding docs should warn that `brew install soapysdr` can change the default `python3`.**

## 2. SoapySDR discovery (no device)

```text
$ SoapySDRUtil --info
Lib Version: v0.9.0-release
API Version: v0.9.0
ABI Version: v0.9
Install root: /opt/homebrew
Search path:  /opt/homebrew/lib/SoapySDR/modules0.9
Module found: /opt/homebrew/lib/SoapySDR/modules0.9/librtlsdrSupport.so (0.3.4)
Available factories... rtlsdr
Available converters...
 -  CF32 -> [CF32, CS16, CS8, CU16, CU8]
 -  CS16 -> [CF32, CS16, CS8, CU16, CU8]
 … (12 converter lines total)
exit=0

$ SoapySDRUtil --find
No devices found!
exit=1

$ SoapySDRUtil --check=rtlsdr
Loading modules... done
Checking driver 'rtlsdr'... PRESENT
exit=0

$ /opt/homebrew/opt/python@3.15/bin/python3.15 -c "import SoapySDR; print(SoapySDR.getAPIVersion(), [dict(d) for d in SoapySDR.Device.enumerate()])"
python bindings 0.9.0 []
```

Note: `--find` exits **1** when nothing is found. A wrapper must treat that as "zero devices", not as a tool failure.

## 3. rtl-sdr tools (no device)

```text
$ rtl_test -t            (Python subprocess, timeout=10)
No supported devices found.
 exit= 1
$ rtl_eeprom
No supported devices found.
 exit= 1
installed: rtl_adsb rtl_biast rtl_eeprom rtl_fm rtl_power rtl_sdr rtl_tcp rtl_test
```

Hazards to gate: `rtl_eeprom` can **rewrite dongle EEPROM** (VID/PID/serial), and `rtl_biast` **switches DC bias power onto the antenna port**, which can damage connected equipment. Both change hardware state. Squawk must never invoke them, and any future bias-tee control needs an explicit, separate approval. `rtl_tcp` opens a network listener.

## 4. Rust binding candidate (metadata only)

```text
$ curl -s -A squawk-phase0-spike https://crates.io/api/v1/crates/soapysdr …
soapysdr 0.5.1 https://github.com/kevinmehall/rust-soapysdr  license "BSL-1.0 OR Apache-2.0"  (2026-05-05)
$ gh api repos/pothosware/SoapySDR → {"license":"BSL-1.0","pushed_at":"2026-10-26T18:35:28Z"}
```

The crate was not compiled in this spike.

## 5. SDR++ (macOS arm nightly)

```text
$ gh api repos/AlexandreRouma/SDRPlusPlus → {"license":"GPL-3.0","pushed_at":"2026-11-18T21:14:13Z"}
$ gh release list -R AlexandreRouma/SDRPlusPlus --limit 5
SDR++ Nightly Build (currently 1.3.2)  Latest  nightly  2022-11-22T07:27:11Z
SDR++ v1.0.4 … 1.0.1 (2021)
$ gh release view nightly … assets include: sdrpp_macos_arm.zip 4240175 (updated 2026-11-18T21:28:17Z), sdrpp_macos_intel.zip,
  sdrpp_windows_x64.zip, Debian/Ubuntu .debs, sdrpp.apk
$ gh api repos/AlexandreRouma/SDRPlusPlus/commits/master
{"sha":"bad387c032d7299b6927a0c462cf98eaedaba835","date":"2026-11-18T21:14:12Z","msg":"handle sigint properly in server mode"}
$ gh release download nightly -R AlexandreRouma/SDRPlusPlus -p sdrpp_macos_arm.zip
$ shasum -a 256 sdrpp_macos_arm.zip
7b5147c3ffc693493d894ec0bc9a63b94757ff6384e79bc28bd342be58a2d37b
```

The `nightly` tag is a **rolling** release: assets are replaced in place, and the release's `targetCommitish` (`f022c21…`, 2022) does not identify the build. The closest master commit before the asset upload is `bad387c…` (2026-11-18T21:14Z, assets uploaded 21:28Z). This is an inference, not a recorded build provenance. Pinning therefore requires recording the artifact SHA-256 above, or building from a commit.

Bundle inspection (unzipped in the scratchpad, never run):

```text
Info.plist: CFBundleVersion 1.3.2, CFBundleIdentifier "oorg.sdrpp.sdrpp" (sic), no CFBundleShortVersionString
Contents/MacOS/sdrpp: Mach-O 64-bit executable arm64
Plugins (31): airspy_source airspyhf_source atv_decoder audio_sink bladerf_source discord_integration dragonlabs_source
  file_source fobossdr_source frequency_manager hackrf_source hermes_source hydrasdr_source limesdr_source
  meteor_demodulator network_sink network_source new_portaudio_sink plutosdr_source radio recorder rfnm_source
  rfspace_source rigctl_client rigctl_server rtl_sdr_source rtl_tcp_source scanner sdrplay_source
  sdrpp_server_source spyserver_source        (no soapy_source in the macOS bundle)
Frameworks: libsdrpp_core, librtlsdr.0, libusb-1.0.0, libfftw3f.3, libvolk.3.3, libglfw.3, libportaudio.2, libhackrf.0,
  libairspy.0, libbladeRF.2, libLimeSuite.23.11-1, … (21 entries)

$ codesign -dv --verbose=2 SDR++.app
Identifier=oorg.sdrpp.sdrpp
CodeDirectory v=20400 size=617 flags=0x2(adhoc) …
Signature=adhoc
TeamIdentifier=not set
$ spctl -a -vv SDR++.app
SDR++.app: rejected
```

**Execution was not performed.** The attempt to run `sdrpp --help` (in a sandboxed `HOME`, with a 10 s timeout) was **denied by this session's permission policy**, because running an ad-hoc-signed, Gatekeeper-rejected downloaded binary needs user approval. The spike did not try to work around this. CLI behaviour below is from source at `bad387c`.

### SDR++ control surfaces, from source at `bad387c` (read via `gh api`, no clone)

- CLI (`core/src/command_args.cpp`): `-a/--addr` "Server mode address", **default `0.0.0.0`**; `-p/--port` default `5259`; `-r/--root` (config dir; macOS bundle default `$HOME/Library/Application Support/sdrpp`, Linux `$HOME/.config/sdrpp`); `-s/--server`; `--autostart`; `-h/--help`; `-c/--con` (Windows only). `core.cpp` handles `--help` and exits **before** the root directory is created.
- Server mode (`core/src/server.cpp`): `net::listen(host, port)` → "Ready, listening on {host}:{port}". **No authentication** code was found (grep for `auth|password` found nothing). With defaults it would expose a raw IQ/control server on all interfaces.
- `rigctl_server` module (`misc_modules/rigctl_server/src/main.cpp`): defaults `host = "localhost"`, `port = 4532`. Commands: `F`/`\set_freq`, `f`/`\get_freq`, `M`/`\set_mode`, `m`/`\get_mode`, `V`/`\set_vfo`, `v`/`\get_vfo`, `\chk_vfo`, `s`, `S`, `AOS`/`\recorder_start`, `LOS`/`\recorder_stop`, `q`/`\quit`, `\start`, `\stop`, `\dump_state`, `\get_powerstat`. **No PTT/transmit command** was found (grep `ptt|"T"|transmit` returned nothing).
- `network_sink` module: defaults `hostname "localhost"`, `port 7355`, `protocol UDP`, `sampleRate 48000`. It streams demodulated audio over TCP or UDP.
- `discord_integration` module: `Discord_Initialize("834590435708108860", …)`, i.e. Discord Rich Presence. It is shipped in the bundle but **not** in `defConfig.moduleInstances`, so it is not enabled by default. It is a privacy concern and must stay disabled in any Squawk-managed config.
- Default config enables `Network Source`, `Network Sink` and `Rigctl Server` module instances.

## 6. Not tested / unknowns

- No SDR device was attached. Real enumeration, sample streaming, sample rates, dropped samples, USB permissions, sleep/disconnect recovery and CPU/RAM were all untested.
- SDR++ was never executed. Startup side effects, the rigctl server running headless, server-mode stability and macOS microphone/network prompts are unknown.
- Whether SDR++ can run without a window in client mode: only `--server` is headless by design.
- The SDR++ nightly build's exact source commit is not recorded upstream.
- The `soapysdr` Rust crate was not compiled or linked.
- `soapyhackrf` / `soapyremote` were not installed or evaluated.
