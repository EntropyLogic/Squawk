# Phase 0 spike evidence — QDMR / `dmrconf` (read-only)

- **Date:** 2026-11-19
- **Host:** macOS 26.5.2 arm64
- **Hardware attached:** none
- **Result:** `dmrconf` was **not executed** on this machine. Evidence below is source-level only, from the pinned upstream tag via the GitHub API; no clone was made.
- **Decision record:** [ADR-003](../../../decisions/ADR-003-dmr-integration.md)

## 1. Binary availability for macOS

```text
$ gh release list -R hmatuschek/qdmr --limit 5
Version 0.15.1  Latest  v0.15.1  2026-06-20T15:12:11Z
Version 0.15.0          v0.15.0  2026-05-10T20:18:10Z
Version 0.14.1          v0.14.1  2026-04-07T08:10:46Z
Version 0.14.0          v0.14.0  2026-03-26T09:29:42Z
Version 0.13.3          v0.13.3  2026-01-19T19:38:31Z

$ gh release view -R hmatuschek/qdmr v0.15.1 --json assets …
qdmr-0.15.1-x86_64.flatpak.zip  2347272
$ (v0.15.0, v0.14.1, v0.14.0) → only qdmr[-x86_64].flatpak.zip ; (v0.13.x, v0.12.x) → no assets
```

**There is no upstream macOS DMG or app bundle in any recent release**, so the planned "download DMG → hdiutil attach → run dmrconf" step could not happen. A `dist/macosx/` packaging directory exists in the source tree, but no artifact is published.

```text
$ brew info qdmr
==> qdmr: stable 0.15.1 (bottled)
Codeplug programming tool for DMR radios
https://dm3mat.darc.de/qdmr/
Not installed
License: GPL-3.0-or-later
Required (8): librsvg, libusb, qtbase, qtmultimedia, qtpositioning, qtserialport, qttools, yaml-cpp
$ brew deps qdmr | wc -l
      56
```

The Homebrew bottle is the only practical macOS binary. It needs **56 transitive formulae** (the Qt 6 stack, cairo, X11 libraries, etc.), none of which were installed. That is outside the authorized install scope of this spike (only `soapysdr`/`librtlsdr` were authorized), so **it was not installed and `dmrconf` was not run**. Installing it needs explicit user approval. Command: `brew install qdmr`.

## 2. Pinned upstream source inspected

```text
$ gh api repos/hmatuschek/qdmr --jq '{license: .license.spdx_id, default_branch, pushed_at}'
{"default_branch":"master","license":"GPL-3.0","pushed_at":"2026-09-13T16:15:31Z"}
$ gh api repos/hmatuschek/qdmr/git/ref/tags/v0.15.1 --jq '.object'
{"sha":"68adc0372b8701bdd5832180ca311f4e2cb4857f","type":"commit"}
$ shasum -a 256 LICENSE  (fetched at v0.15.1)
3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986   "GNU GENERAL PUBLIC LICENSE Version 3, 29 June 2007"
README.md "License": "…either version 3 of the License, or (at your option) any later version." → GPL-3.0-or-later
```

`cli/` at v0.15.1 contains `main.cc`, `detect.cc`, `verify.cc`, `readcodeplug.cc`, `writecodeplug.cc`, `writecallsigndb.cc`, `encodecodeplug.cc`, `encodecallsigndb.cc`, `decodecodeplug.cc` and `infofile.cc`. `lib/` has 343 entries.

## 3. `dmrconf` CLI surface (from `cli/main.cc` @ v0.15.1)

Commands (positional `command`): `detect`, `verify`, `read`, `write`, `write-db`, `encode`, `encode-db`, `decode`, `info`.

Options: `--help`, `--version` (Qt built-ins); `-V/--verbose`; `--loglevel`; `-c/--csv`; `-y/--yaml`; `-b/--bin`; `-m/--manufacturer` (decode a vendor CPS file); `-D/--device`; `-R/--radio`; `-i/--id`; `-n/--limit`; `-B/--database`; `--init-codeplug`; `--update-device-clock`; `--auto-enable-gps`; `--auto-enable-roaming`; `--ignore-limits`; `--list-radios`.

Safety-relevant help text, quoted from source:

- `-R/--radio`: "This option can also be used to override the auto-detection of radios. **Be careful using this option when writing to the device. A incompatible code-plug might be written.**"
- `--init-codeplug`: "Initializes the code-plug in the radio. If not present (default) the code-plug gets updated, maintaining all settings made earlier." In other words, `write` is a read-merge-write by default.
- `--update-device-clock`: "the device clock gets set to the system time on any transfer to the radio". This is a hidden device-state change.
- `--ignore-limits`: "Disables some limit checks."

Offline codeplug conversion exists in source: `encode` (YAML/CSV → binary) and `decode` (binary or manufacturer file → YAML). Both require `--radio`. `decodecodeplug.cc` and `encodecodeplug.cc` each handle **19 radio keys**: D168UV, D578UV, D868UVE, D878UV, D878UVII, DM1701, DM32UV, DMR6X2UV, DMR6X2UV2, DR1801UV, GD73, GD77, MD2017, MD390, OpenGD77, OpenRTX, OpenUV380, RD5R, UV390. Upstream ships YAML examples (`examples/minimal.yaml`, `kw.yaml`, `pmr.yaml`, `potsdam.yaml`, `sat.yaml`, …) that would make a good offline encode→decode round-trip fixture once `dmrconf` is installed.

`detect` (`cli/detect.cc`) uses `autodetect`/`radiointerface` to enumerate USB/serial devices. It is **device discovery** and was not considered safe for a probe.

## 4. Linux permission rules shipped upstream

`dist/99-qdmr.rules` @ v0.15.1 (excerpt):

```text
SUBSYSTEM=="usb", ATTRS{idVendor}=="1206", ATTRS{idProduct}=="0227", MODE="660", GROUP="dialout"   # Radioddity GD-73
SUBSYSTEM=="usb", ATTRS{idVendor}=="0483", ATTRS{idProduct}=="df11", MODE="660", GROUP="dialout"   # TYT MD-UV380
SUBSYSTEM=="usb", ATTRS{idVendor}=="15a2", ATTRS{idProduct}=="0073", MODE="660", GROUP="dialout"   # RD-5R / GD-77
ATTRS{idVendor}=="28e9" ATTRS{idProduct}=="018a", ENV{ID_MM_DEVICE_IGNORE}="1"                    # AnyTone (GD32)
ATTRS{idVendor}=="2e3c" ATTRS{idProduct}=="5740", ENV{ID_MM_DEVICE_IGNORE}="1"                    # AnyTone D578UV (STM32)
ATTRS{idVendor}=="067b" ATTRS{idProduct}=="23a3", ENV{ID_MM_DEVICE_IGNORE}="1"                    # DR-1801UV
```

`0483:df11` is the generic STMicroelectronics DFU bootloader ID, which many unrelated devices share. **A VID:PID match is not radio identity.** `067b:23a3` is a Prolific USB-serial bridge, which is a cable, not a radio.

## 5. Alternative: dmrconfig (OpenRTX fork)

```text
$ gh api repos/OpenRTX/dmrconfig --jq '{license: .license.spdx_id, pushed_at, archived}'
{"archived":false,"license":"BSD-3-Clause","pushed_at":"2025-08-02T16:41:42Z"}
latest commit f9bc00c4abc5f228af4882746120dbd94d5c9e99 (2025-08-02)
$ brew search dmrconfig
Error: No formulae or casks found for "dmrconfig".
```

dmrconfig is a plain C program with a Makefile that needs `libusb-1.0` via pkg-config, and it includes `hid-macos.c`. It was not built. Its shipped `99-dmr.rules` uses `MODE="666"` (world-writable USB access), which Squawk must not copy; ARCHITECTURE.md forbids blanket 666 rules. The last upstream activity was in 2025.

## 6. Not tested / unknowns

- `dmrconf --version`, `--help`, `--list-radios`, `encode`, `decode`, `detect` and `info` were **never executed**: blocked on installing the Qt-based Homebrew formula.
- Whether `encode` → `decode` is lossless for any model; per-model YAML coverage of vendor fields.
- macOS code signing of Homebrew's `dmrconf` (bottles are ad-hoc/linker-signed, not notarized).
- Windows packaging (upstream does not publish Windows binaries in these releases).
- Behaviour of `--update-device-clock` / `--init-codeplug` defaults on real devices.
- The `qdmr` probe's `--version` parsing has been tested against a stub that replays Qt's documented `<app> <version>` format, not against a real binary.
