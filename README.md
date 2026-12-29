# Squawk 🦜 — The Open Radio Platform

> **Status: early development.** No radio has been verified with Squawk yet. Writing is switched off for every radio except the Baofeng BF-F8HP, which is enabled only for a supervised test that has not been completed. There are no installers; you run it from source. This branch is ahead of `main` and still under review.

Squawk is a free, open-source, local-first desktop workspace for analog radio programming, digital/DMR codeplugs, SDR listening, Meshtastic messaging, and a local AI assistant. It is a Tauri app with a React UI and a Rust core that owns storage, safety policy and the worker processes that talk to CHIRP, QDMR, Meshtastic nodes and SDR receivers. Those tools, and Ollama for the assistant, are installed separately; nothing from them is bundled.

![Squawk brand](public/brand/squawk-logo-horizontal.svg)

## Quick start (no hardware required)

Requirements: Node.js 20+ / npm 10+.

```bash
npm install
npm run dev
```

Open http://127.0.0.1:1420 in your browser. The demo runs with sample data saved in your browser's `localStorage` (not encrypted; do not store secrets or sensitive codeplugs). You can edit draft channels, save browser-local profile snapshots, export JSON, add digital contacts and zones, and approve or reject example actions from a built-in demo assistant. Radio import, the Signal lab and the local AI model need the desktop app.

```bash
npm run test
npm run check
npm run build
python3 -m unittest discover -s adapters -p "test_*.py"
cargo test --manifest-path src-tauri/Cargo.toml --lib   # needs Rust
```

### Native macOS desktop dev

Install the Rust toolchain and Xcode Command Line Tools, then:

```bash
xcode-select --install # if not already present
rustup update stable
npm run desktop
```

On Windows/Linux, follow the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/). `npm run desktop:build` packages the Tauri shell once the platform toolchain is configured. The UI has no shell, filesystem or USB permissions. It can call only the commands listed in `src-tauri/src/lib.rs`, each with a note of what it touches, and radio and receiver access runs in separate supervised processes. Developer setup, test commands and the database location are in [docs/ONBOARDING.md](docs/ONBOARDING.md).

### Optional tools

| For | Install |
|---|---|
| Analog radios (CHIRP) | `scripts/chirp-dev-setup.sh` (pinned, checksum-verified, kept outside the repository). Never `pip install chirp`: that is an unrelated project |
| DMR codeplugs (QDMR) | `brew install qdmr`, then `scripts/qdmr-dev-setup.sh` |
| SDR receivers | `brew install soapysdr soapyrtlsdr` (RTL-SDR). Without it, the Signal lab offers a simulated receiver |
| Meshtastic messaging | `scripts/meshtastic-dev-setup.sh` (official Python client 2.7.11, pinned, kept outside the repository). Without it, only a simulated node is available |
| Local AI assistant | [Ollama](https://ollama.com) and a model of your choice |

## Contributing

Read **[CONTRIBUTING.md](CONTRIBUTING.md)**, **[AGENTS.md](AGENTS.md)** (the engineering and safety rules, for people and coding agents), **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** and **[docs/SAFETY.md](docs/SAFETY.md)**. Progress is tracked in **[docs/ROADMAP.md](docs/ROADMAP.md)**, and what has actually been tested in **[docs/TEST-MATRIX.md](docs/TEST-MATRIX.md)**. The software for Phases 0–4 is on `main`; this branch adds the redesign, channel lists, repeater finder and Meshtastic messaging. Phase 5 (community) is planned.

## Repo map

```text
src/                      React UI, typed domain, browser demo assistant
src-tauri/                Tauri v2 shell and Rust core: storage, policy, assistant, SDR worker
adapters/chirp/           CHIRP worker process
adapters/qdmr/            QDMR/dmrconf worker process
adapters/meshtastic/      Meshtastic worker process
adapters/sdrpp/           SDR++ / SoapySDR notes & safe probe (the SDR worker is in src-tauri/)
adapters/ai/              Ollama tool gateway contract and safety policy
public/brand/             Approved Squawk vector branding and tokens
docs/PRD.md               Product requirement document
docs/ARCHITECTURE.md      Engine boundaries, domain schema, data flow
docs/ROADMAP.md           Six milestones including Phase 0
docs/prompts/             Six copy-ready Codex milestone briefs
docs/SAFETY.md            Read/write/transmit/AI safeguards
docs/LICENSING.md         License inventory and compliance work
schemas/                  Portable data interchange JSON Schema
tests/                    TypeScript safety and domain tests
samples/                  Sample JSON profile without transmit permissions
```

## What works today?

| Capability | Status |
|---|---|
| Desktop app | Runs on macOS (Apple Silicon). Windows and Linux are not tested |
| Channel, zone and contact editing; validation; JSON and CSV export | Working. Validation is not a legal or device check |
| Channel lists and team plans | Working: lists with or without a radio, side-by-side copying, checks against a model's limits, and printable team channel cards |
| Local storage (desktop app) | Working: SQLite with profile revisions, checksummed image backups and a hash-chained audit log. The database is not encrypted |
| CHIRP image import, backup, decode, edit, write preview and approval | Working against pinned upstream CHIRP |
| CHIRP radio coverage | All 574 CHIRP drivers reachable; 530 pass Squawk's pipeline offline with upstream data. **0 verified on hardware.** See [docs/compatibility/CHIRP-COVERAGE.md](docs/compatibility/CHIRP-COVERAGE.md) |
| CHIRP radio read over serial | **Experimental.** Tested on one radio, a Baofeng BF-F8HP: repeated reads were identical and matched CHIRP's own download. Other models are tested offline or over an emulated link only |
| DMR codeplugs through QDMR | Import, editing, write preview and conversion preview work offline against `dmrconf` 0.15.1. Reading a radio is **experimental, unverified on hardware** |
| Radio writes | **Not verified on any radio.** You can preview and approve a change for any supported radio, but the write is refused unless the model is on the allowlist. The only entry is the Baofeng BF-F8HP, for a supervised test that is still pending. DMR writes are always refused |
| Transmit settings on new channels | New channels on **amateur** frequencies are set up to transmit by default (US band edges); turn this off in Settings › Channels. Other channels stay receive-only. You are responsible for transmitting only where your licence allows |
| SDR receiver (Signal lab) | Working, receive only: spectrum, waterfall, FM/AM audio, recording and presets. Tested with one receiver, an RTL-SDR Blog V4, on macOS |
| Local AI assistant (Ollama) | Working, with models on your own computer only. It can only propose changes, which you apply or reject. Small models are of limited help: see the [Phase 3 report](docs/reports/PHASE-3-REPORT.md) |
| Repeater lists | On first start, the desktop app downloads the free [HearHam](https://hearham.com) directory (about 10 MB, no account); you can turn this off in Settings › Assistant. You can also import CSV or HearHam JSON files, or add an `https://` list you are allowed to use |
| Messages (Meshtastic) | **Mostly unverified on hardware.** Joining the public mesh was run and verified on one node, a LilyGO T-Echo over USB. Sending, groups, invites and team setup are tested only against a simulated mesh. No Bluetooth or TCP yet |
| Community compatibility reports and extensions | Planned (Phase 5) |

## Upstream software

Squawk does not include code from any of these projects. How each one is used:

- [CHIRP](https://github.com/kk7ds/chirp) — analog radio drivers (GPLv3 family). Installed by you, run as a separate process
- [QDMR](https://github.com/hmatuschek/qdmr) / `dmrconf` — DMR codeplug functions (GPLv3-or-later). Installed by you, run as a separate process
- [dmrconfig](https://github.com/OpenRTX/dmrconfig) — an alternative DMR path (BSD-3-Clause). Not used
- [SDR++](https://github.com/AlexandreRouma/SDRPlusPlus) — SDR reference (GPLv3). Not used
- [SoapySDR](https://github.com/pothosware/SoapySDR) — SDR hardware abstraction (Boost 1.0). Installed by you, loaded at run time
- [Meshtastic](https://github.com/meshtastic/python) — official Python client (GPLv3). Installed by you, run as a separate process. Meshtastic® is a registered trademark of Meshtastic LLC; Squawk is not affiliated with or endorsed by the project
- [Ollama](https://github.com/ollama/ollama) — local model runner (MIT; each model has its own license). Installed and run by you

Every integrated backend must record a *pinned tested upstream version*, source attribution, exact license, generated binaries and the hardware/firmware compatibility test evidence.

## Branding

The previously approved Squawk parrot SVG set is included in `public/brand/`, not replaced with a generic icon. See `public/brand/BRAND-README.md`.

## License

Squawk's original code and documentation: **GPL-3.0-only**, see [LICENSE](LICENSE). Each third-party dependency remains under its own license; see [docs/LICENSING.md](docs/LICENSING.md). Distributing a bundled build needs a license review, proper notices and corresponding source as required. This is not legal advice.

## Safety

No autonomous RF transmission or firmware flashing. The one feature that transmits is Messages, and a message goes out only when you press Send or Retry. No direct LLM→shell/USB calls. Radio writes need *device identity + immutable backup + exact diff + deterministic validation + explicit, per-action approval + verified readback*. See `docs/SAFETY.md`.
