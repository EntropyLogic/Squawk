# Signed build plan (macOS, Windows, Linux)

**Status:** plan. No release artifacts are produced in Phase 0, and nothing is signed yet. `npm run desktop:build` produces unsigned local bundles for development only.

## Common rules

- Builds come from CI on a tagged commit with `npm ci` and the committed `Cargo.lock`. Version = git tag; the build records the commit SHA and the pinned upstream adapter versions.
- **No automatic firmware updater, ever, in v1.** An app auto-updater, if added, must verify a signature (Tauri updater with a minisign key held offline) and never update adapters or upstream tools silently.
- Release gates: all test suites green, clippy clean, licence review of the bundle (`docs/LICENSING.md`), corresponding-source archive for every GPL component shipped, and release notes listing **only** squawk-verified hardware with links to its evidence.
- Signing secrets live in the CI secret store with environment protection (manual approval); never in the repo. Forks and pull requests never get signing secrets.
- Publish SHA-256 checksums and a signed checksum file (minisign or GPG) next to every artifact.

## macOS (first)

- **Identity:** Apple Developer ID Application certificate; Developer ID Installer if a `.pkg` is shipped.
- **Hardened runtime on**, with minimal entitlements. Not sandboxed in v1 (see `docs/design/HARDWARE-PERMISSIONS.md`). Expected entitlements: none for serial/USB outside the sandbox. Any added entitlement must be justified in this file.
- **Notarization** with `notarytool` (App Store Connect API key in CI), then staple the ticket to the `.app` and `.dmg`.
- Helper binaries (Python runtime, adapter workers, `dmrconf` if ever bundled) must each be signed with the same identity and hardened runtime; otherwise notarization fails. Third-party binaries are never re-signed without a licence check.
- Verify in CI: `codesign --verify --deep --strict`, `spctl -a -vv -t exec`, `xcrun stapler validate`.
- Apple Silicon first; a universal binary (`aarch64` + `x86_64`) once Intel testing exists.

## Windows

- **Authenticode** signing of the `.exe`/`.msi` (Tauri NSIS or WiX), preferably via Azure Trusted Signing or an EV/OV certificate held in an HSM, with RFC 3161 timestamping.
- Sign all bundled executables (workers, Python launcher). Never ship unsigned kernel drivers. USB driver replacement remains a documented user step (see the permissions plan).
- Install per-user by default (no admin prompt); the WebView2 runtime uses the evergreen bootstrapper.
- Verify in CI: `signtool verify /pa /v`.

## Linux

- Artifacts: AppImage and `.deb` first (Tauri bundler); `.rpm` later. Flatpak is deferred because of broad `--device=all` hardware access (see the permissions plan).
- Sign the checksum file with the project GPG key (published fingerprint). Optionally embed an AppImage signature.
- Packages must **not** install udev rules or add users to groups automatically. Opt-in rules ship as documentation or a separate, clearly named package with exact VID:PID matches and `TAG+="uaccess"`, never `MODE="0666"`.

## Bundled upstream components (decision pending, see ADRs)

| Component | If bundled, also ship |
|---|---|
| CHIRP (GPL-3.0) | Pinned commit, full corresponding source, notices; resolve provenance of the 16 header-less files first (ADR-002) |
| QDMR `dmrconf` (GPL-3.0-or-later) + Qt (LGPL/GPL) | Source for the exact build, Qt notices and relinking information (ADR-003) |
| SoapySDR (BSL-1.0), SoapyRTLSDR (MIT), librtlsdr (GPL-2.0-or-later), libusb (LGPL-2.1-or-later) | Notices; source for GPL/LGPL parts (ADR-004) |
| Ollama / model weights | **Never bundled.** User-installed; the model licence is shown in the UI (ADR-006) |
