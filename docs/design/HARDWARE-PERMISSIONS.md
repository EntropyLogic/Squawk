# Hardware permission strategy per OS (plan)

**Status:** plan only. Phase 0 requests no device permission on any OS: the Tauri capability set is `core:default`, there are no serial/USB crates or plugins (enforced by `tests/reachability.test.ts`), and the native process holds no device handles (`docs/evidence/phase-0/native-launch.md`).

## Principles

- **Least privilege, per device, at time of use.** No privileged background service, no setuid helpers, no installer-time blanket rules.
- **Never guess a port.** The user picks the exact port and model; USB VID:PID is a hint, never identity (generic IDs such as STM32 DFU `0483:df11` and Prolific `067b:23a3` are shared by unrelated devices).
- **Explain, don't escalate.** When access is denied the UI shows `PERMISSION_DENIED` with OS-specific steps. Squawk never asks for administrator rights to work around it.
- **Workers open devices, not the webview.** Device handles live only in the supervised worker process.

## macOS (first target)

| Device type | Access path | Permission |
|---|---|---|
| USB-serial programming cables (FTDI, CP210x, CH34x, PL2303) | `/dev/cu.*` | None for a non-sandboxed, Developer-ID-signed app. Some chipsets need the vendor's driver; Squawk links to it and never installs drivers itself. |
| Native-USB DMR radios (HID / libusb, e.g. some AnyTone/TYT) | IOKit via libusb/hidapi in the worker | No entitlement outside the App Sandbox. Squawk is not sandboxed in v1. If the Mac App Store is ever targeted, `com.apple.security.device.usb` / `.serial` would be added explicitly. |
| RTL-SDR | libusb via SoapySDR | Same as above. |
| Audio out (SDR) | CoreAudio output | No prompt for output; microphone access is never requested. |

Hardened runtime stays on. No `disable-library-validation` entitlement unless a bundled worker requires it, and then it is documented in the signing plan.

## Windows

- Serial: `COMn` ports need no elevation. Ports are listed from SetupAPI (friendly name and hardware ID), and the user chooses.
- Native-USB radios / RTL-SDR need a WinUSB driver bound to the device (Zadig-style). Squawk **documents** this and never silently replaces drivers. A future optional signed INF would target exact VID:PID pairs only.
- No service, no elevation for normal use.

## Linux

- Serial: membership of `dialout` (Debian/Ubuntu) or `uucp` (Arch/Fedora). Squawk detects missing membership and shows the exact command; it never runs `sudo` itself.
- Native USB: an **opt-in** udev rule scoped to exact VID:PID with `TAG+="uaccess"` (logged-in seat user only). **Never `MODE="0666"`** (upstream dmrconfig ships 666; Squawk must not adopt it).
- ModemManager probing USB-serial cables: ship an opt-in rule with `ENV{ID_MM_DEVICE_IGNORE}="1"` for the exact IDs, and document it.
- RTL-SDR: the `dvb_usb_rtl28xxu` kernel driver claims the device; document blacklisting, never do it automatically.
- Flatpak (if offered): `--device=all` is broad; prefer a native package for hardware use and document the trade-off.

## Phase 1 acceptance for permissions

- On each OS: permission denied, device busy (another program has the port), device unplugged mid-read and sleep/wake are all reproduced with a real cable and produce the normalized error with correct guidance. Nothing is retried; nothing is written.
- Installer/package review confirms no global rules, services or elevated helpers were added.
