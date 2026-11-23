# Licensing and attribution inventory (review before shipping)

Squawk's **new original starter code** is licensed GPL-3.0-only, including source under `src/`, `src-tauri/`, adapters' initial code and docs, unless individually noted. The Squawk parrot logo is separately created project artwork; do not assume GPL on third-party branding.

| Reference | Repository | Preliminary license from upstream | Intended integration |
|---|---|---|---|
| CHIRP | https://github.com/kk7ds/chirp | GPL-3.0 family; inspect per-file headers | Python adapter, not bundled yet |
| QDMR | https://github.com/hmatuschek/qdmr | GPL-3.0-or-later | `dmrconf` 0.15.1 run as a separate, user-installed program (Homebrew); not bundled or vendored |
| SDR++ | https://github.com/AlexandreRouma/SDRPlusPlus | GPL-3.0 (and some subcomponent licenses) | SDR spike; not bundled yet |
| dmrconfig | https://github.com/OpenRTX/dmrconfig | BSD-3-Clause | Alternative DMR driver research |
| SoapySDR | https://github.com/pothosware/SoapySDR | Boost Software License 1.0 | SDR hardware abstraction |
| OpenRTX | https://github.com/OpenRTX/OpenRTX | GPLv3 plus third-party components | Future research only |
| Ollama | https://github.com/ollama/ollama | Check license at pinned revision | Optional local service; model licenses separately |

**Must-do audit before combining source or distributing integrated binaries:** pin exact versions; inspect all component sublicenses, plugin/module dependencies, trademarks, required notices, source publication, installation information if applicable, and any transitive or codec patent issues. Separate processes are not a magic license exemption; consult qualified legal guidance when needed.

Code contributors should receive appropriate credit. Preserve upstream attribution and do not claim third-party code or their device implementations as wholly original Squawk work.

## Phase 0 findings (2026-11-19)

### Upstream projects inspected (not vendored, not bundled)

Nothing from these projects was copied into this repository. All downloads stayed in a temporary scratch directory. Details and hashes are in `docs/evidence/phase-0/spikes/` and the ADRs.

| Project | Pinned for evidence | Licence observed | Open licence actions before any bundling |
|---|---|---|---|
| CHIRP | kk7ds/chirp `86e9d31` (2026-11-18) | `COPYING` GPL-3.0; 158 files GPL-3+, 89 files GPL-2+ headers | 16 files have no header (incl. vendored `chirp/pyPEG.py`): resolve provenance. PyPI `chirp` is an unrelated project. |
| QDMR / dmrconf | `v0.15.1` (`68adc03`) | GPL-3.0-or-later (LICENSE SHA-256 `3972dc97…6986`) | Qt (LGPL/GPL) and yaml-cpp (MIT) notices; per-file headers in `lib/` only sampled |
| dmrconfig | not built | BSD-3-Clause | attribution; do not adopt its `MODE="666"` udev rule |
| SDR++ | nightly bundle 1.3.2 (zip `7b5147c3…2d37b`) | GPL-3.0 + bundled vendor SDK dylibs | audit bundled proprietary SDKs (e.g. SDRplay) before any redistribution |
| SoapySDR / SoapyRTLSDR / librtlsdr / libusb | 0.9.0 / 0.3.4 / 2.0.3 / 1.0.30 (Homebrew, dev machine only) | BSL-1.0 / MIT / GPL-2.0-or-later / LGPL-2.1-or-later | notices; source for GPL/LGPL parts if bundled |
| Ollama | 0.40.16 | MIT | never bundled; model weights have their own licences (e.g. Llama 3.2 Community License) |

### Squawk's own dependencies added in Phase 0

- **Rust (shipped in the native app):** `rusqlite` 0.43 (MIT) with bundled SQLite (public domain), `sha2`, `hex`, `base64`, `serde_json`, `thiserror` (MIT OR Apache-2.0), `tokio` (MIT). Full transitive set for aarch64-apple-darwin: 249 crates, all permissive or weak-copyleft and GPL-3.0-compatible: mostly MIT/Apache-2.0; Unicode-3.0 (18); Zlib; BSD-3-Clause; MPL-2.0 (5: `cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext`, `selectors`, via Tauri's HTML tooling); Apache-2.0-only (`tao`). Regenerate with `cargo metadata` before each release.
- **npm runtime (shipped in the web bundle):** react / react-dom (MIT), lucide-react (ISC), @tauri-apps/api (Apache-2.0 OR MIT). Unchanged in Phase 0.
- **npm dev-only (not shipped):** ajv 8.20, ajv-formats 3.0.1, fast-check 4.10 (all MIT), used only for schema-equivalence and property tests.
- **Brand:** the approved Squawk parrot SVGs are unchanged and pinned by SHA-256 in `tests/fixtures/brand-sha256.json`.

This inventory is engineering due diligence, not legal advice.

## Phase 1 additions (2026-11-19)

- **CHIRP** is user-provisioned by `scripts/chirp-dev-setup.sh` into `~/.cache/squawk/chirp/<pin>/`, outside the repository. It is not bundled and not vendored. Squawk runs it as a separate supervised process.
- **pyserial 3.5** (BSD-3-Clause) is installed into that private venv with hash pinning. It is not shipped by Squawk.
- **Upstream CHIRP test images** are read in place for tests and never copied into this repository. `docs/evidence/phase-1/e2e/uv5r-import.json` contains channel names decoded from CHIRP's public test image `Baofeng_UV-5R.img` (GPL-3.0 project test data, not personal data).
- No new Rust or npm runtime dependencies were added in Phase 1.

## Phase 2 findings (2026-11-20)

- **QDMR / dmrconf 0.15.1** is installed by the user (`brew install qdmr`, owner-approved) and run by the QDMR worker as a separate process. Nothing from QDMR is copied into this repository, and Squawk ships no QDMR binary. The Homebrew build is ad-hoc signed and depends on Qt 6 (LGPL/GPL) and yaml-cpp (MIT). Bundling it later would bring their notice and corresponding-source obligations; review before any distribution.
- **PyYAML 6.0.3** (MIT), the worker's only Python dependency, is installed hash-pinned (`--require-hashes --only-binary=:all:`) into a private virtual environment by `scripts/qdmr-dev-setup.sh`. It is not vendored.
- **Test fixtures** `tests/fixtures/qdmr/*.yaml` were written for Squawk (fictional names and radio IDs, GPL-3.0-only). QDMR's example codeplugs were used only in a scratch directory during the spike and are not in the repository.
- **No new Rust or npm runtime dependencies** were added in Phase 2.

## Phase 3 findings (2026-11-22)

- **Ollama** (MIT) is installed and run by the user; Squawk talks to it over HTTP on 127.0.0.1 and does not bundle or redistribute it.
- **Model weights are never bundled or downloaded by Squawk.** Each model keeps its own licence. The Assistant page shows the licence text Ollama reports for the chosen model. The models used in the Phase 3 evaluation were already installed by the user: `llama3.2:latest` (Llama 3.2 Community License) and `qwen3.5:9b` (licence as reported by `ollama show`, recorded in `docs/evidence/phase-3/e2e/agent-model-details.json`).
- The Ollama client is about 150 lines of Squawk code on tokio's TCP socket (tokio's `net` feature enabled; no new crate). The glossary is original Squawk text.
- **Repeater lists (ADR-007):** `ureq` 3.5 (MIT OR Apache-2.0), with `native-tls` (MIT OR Apache-2.0) and its platform back-ends: `security-framework` (macOS), `schannel` (Windows) and `openssl` (Linux; Apache-2.0 crate). All the new transitive crates are MIT or Apache-2.0, except `webpki-root-certs` (Mozilla's CA list, **CDLA-Permissive-2.0**, a permissive data licence that requires a notice). **Linux packages must link OpenSSL 3.x** (Apache-2.0); OpenSSL 1.x's licence is not GPL-compatible.
- **HearHam directory (ADR-007 amendment):** HearHam describes its repeater data as "free to use and free to use in your application". Squawk records its address as a built-in source and each user's copy downloads to their own computer (on first start, unless turned off). Squawk does not bundle, mirror or redistribute it.
- **NOAA Weather Radio transmitters (bundled):** `src-tauri/data/nwr-transmitters.csv` (1,035 transmitters, as of 2026-11-23) is converted from NOAA/National Weather Service station data by `scripts/nwr-transmitters.py`. Works of the US government are not subject to copyright in the US (17 U.S.C. § 105); the source is credited in the app and in `docs/design/REPEATER-FINDER.md`.
- **No repeater data is shipped.** Users import or download lists they are entitled to use. For example, RepeaterBook's export terms allow registered users personal, non-commercial use without redistribution. Squawk stores the user's copy locally and never redistributes it.
- **Evaluation fixtures** (`evals/agent/cases.json`) are synthetic data written for Squawk.

## Phase 4 findings (2026-11-22)

- **SoapySDR 0.9.0** (BSL-1.0), **SoapyRTLSDR 0.3.4** (MIT), **librtlsdr 2.0.3** (GPL-2.0-or-later) and **libusb 1.0.30** (LGPL-2.1-or-later) are installed by the user (`brew install soapysdr soapyrtlsdr`). Squawk loads `libSoapySDR` at run time in its separate worker process. Nothing is linked at build time, copied into the repository or shipped. If a release ever bundles these libraries, it must include their notices and offer the GPL/LGPL corresponding source. A notarised macOS build would also need either the `disable-library-validation` entitlement or signed copies (see ADR-004).
- **New Rust crates:** `libloading` 0.8.9 (ISC; 0.7.4 was already in the tree via Tauri), `rustfft` 6.4.1 with `num-complex` 0.4.6, `num-integer` 0.1.47, `primal-check` 0.3.4, `strength_reduce` 0.2.4 and `transpose` 0.2.3 (all MIT OR Apache-2.0), and a direct `libc` 0.2 dependency (MIT OR Apache-2.0; already present transitively). All are compatible with GPL-3.0-only.
- **No SDR++ code or binary** was used. The Phase 4 SDR++ run was skipped by the owner, and nothing from SDR++, GQRX or other SDR projects was copied. The DSP (windowed-sinc FIR, decimation, FM discriminator, de-emphasis, Goertzel pilot detector) is original Squawk code written from textbook methods.
- **No broadcast audio is committed.** Hardware tests write recordings to a temporary folder and delete them. Evidence contains spectrum frames and statistics only.

## Workstation redesign (2026-11-22)

- **Fonts (npm runtime, shipped in the web bundle):** `@fontsource-variable/inter` 5.3.0, `@fontsource-variable/space-grotesk` 5.3.0 and `@fontsource/ibm-plex-mono` 5.3.0. The packages and the font files they contain are licensed under the **SIL Open Font License 1.1** (OFL-1.1), which allows bundling with GPL software. The font files are served from the app bundle; nothing is fetched from a font CDN (the CSP and `tests/reachability.test.ts` forbid remote URLs). The OFL notices travel with the packages in `node_modules/*/LICENSE`; a release must include them alongside the app's other notices. The font names are reserved names under the OFL: Squawk ships them unmodified and does not rename or alter them.
- **No other new dependencies.** Icons are still `lucide-react` (ISC). No UI framework, component library or CSS framework was added; the design system in `src/ui/` is original Squawk code.
- The approved parrot SVGs in `public/brand` are unchanged (pinned by `tests/fixtures/brand-sha256.json`).

## Squawk Messages (2026-11-23, ADR-009)

- **Meshtastic Python client 2.7.11** (`meshtastic` on PyPI, GPL-3.0-only, the same licence as Squawk).
  - It is not vendored or bundled. `scripts/meshtastic-dev-setup.sh` installs it per user into `~/.cache/squawk/meshtastic/2.7.11/venv`.
  - It runs only in the separate worker process `adapters/meshtastic/meshtastic_worker.py`.
  - Its dependencies and their licences are pinned and recorded in `adapters/meshtastic/requirements.lock`. Each is GPL-3.0 compatible: bleak, charset-normalizer, PyYAML, tabulate, urllib3 and pyobjc (macOS only) are MIT; certifi is MPL-2.0; idna and protobuf are BSD-3-Clause; pyserial is BSD; Pypubsub is BSD-2-Clause; requests is Apache-2.0; packaging is Apache-2.0 or BSD-2-Clause.
  - A release that bundles them must ship their notices.
- **Meshtastic protobufs.** The worker contains a small encoder and decoder for the `ChannelSet`, `ChannelSettings` and `LoRaConfig` fields that invite links use. It is original code, written from the field numbers in the official protobufs (GPL-3.0), and a test checks it against them when the library is installed.
- **qrcode-generator 2.0.4** (npm runtime, MIT, by Kazuhiko Arase). It draws the invite QR code locally; nothing is sent to a QR service. "QR Code" is a registered trademark of DENSO WAVE INCORPORATED.
- **Meshtastic® is a registered trademark of Meshtastic LLC.** Squawk uses the name only to say what it works with. It is not affiliated with or endorsed by the Meshtastic project.

