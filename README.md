# Squawk 🦜 — The Open Radio Platform

> **Status: development starter / interactive demo, not a radio programming release.**

Squawk is a free, open-source, local-first desktop workspace for analog radio programming, digital/DMR codeplugs, SDR listening, and a local AI assistant. This repository gives you a real, branded React desktop app shell, radio domain model, validation, mock workflows and an end-to-end *implementation plan* for six phases. It **does not** ship working CHIRP, QDMR, SDR++, Ollama or physical USB write integrations yet. All hardware writes are intentionally disabled.

![Squawk brand](public/brand/squawk-logo-horizontal.svg)

## Quick start (no hardware required)

Requirements: Node.js 20+ / npm 10+.

```bash
npm install
npm run dev
```

Open http://127.0.0.1:1420 in your browser. The demo runs with sample data saved in your browser's `localStorage` (not encrypted; do not store secrets or sensitive codeplugs). You can edit draft channels, save browser-local profile snapshots, export JSON, add digital contacts and zones, preview a static SDR screen, and approve/reject deterministic example assistant actions.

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

On Windows/Linux, follow the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/). `npm run desktop:build` packages the Tauri shell once the platform toolchain is configured. The Tauri backend exposes only status and local-storage commands (`src-tauri/src/lib.rs` `COMMANDS`) and grants no shell, filesystem or USB permissions. Developer setup, test commands and the database location are in [docs/ONBOARDING.md](docs/ONBOARDING.md).

## Where to start with Codex

1. Read **[AGENTS.md](AGENTS.md)** (non-negotiable agent instructions).
2. Read **[docs/PRD.md](docs/PRD.md)** (full product scope).
3. Read **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** and **[docs/SAFETY.md](docs/SAFETY.md)**.
4. Execute **[docs/prompts/PHASE-0.md](docs/prompts/PHASE-0.md)**, pass its gates, then follow Phases 1–5 in order.
5. Track status in **[docs/ROADMAP.md](docs/ROADMAP.md)** and update the acceptance evidence in `docs/TEST-MATRIX.md`.

Do not ask Codex to build every phase in one giant unreviewed change. The roadmap covers all phases, but physical radios and SDRs require model/firmware-specific testing.

## Repo map

```text
src/                      React UI, typed domain, deterministic demo assistant
src-tauri/                Tauri v2 desktop shell, minimal Rust commands
adapters/chirp/           CHIRP worker integration contract & safe probe
adapters/qdmr/            QDMR/dmrconf adapter contract & safe probe
adapters/sdrpp/           SDR++ / SoapySDR integration contract & safe probe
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

## What is genuinely functional in this starter?

| Capability | Status |
|---|---|
| Responsive desktop UI, light workspace + dark sidebar | Working demo |
| Portable channel/profile/zone/contact model | Working v1 schema |
| Local draft edits, JSON export, browser snapshots | Working demo |
| Profile format validation | Working baseline (not device/legal validation) |
| Deterministic sample natural-language plans + review | Working demo (not LLM) |
| Tauri native container | Builds and launches on macOS arm64 (Phase 0 evidence); Windows/Linux not yet tested |
| Local SQLite store (native app) | Working: migrations, profile head + immutable revisions, immutable checksummed image backups, hash-chained audit log |
| Adapter contract v1 + Rust supervisor | Implemented and tested **against a simulator only**; no real backend connected |
| CHIRP image import, immutable backup, decode, edit, write preview + approval | Working against pinned upstream CHIRP (user-provisioned; native app) |
| CHIRP radio coverage | All 574 CHIRP drivers reachable; 530 pass Squawk's pipeline offline with upstream data (376 own image, 118 sibling, 36 live-mode); **0 verified on hardware**. See [docs/compatibility/CHIRP-COVERAGE.md](docs/compatibility/CHIRP-COVERAGE.md) |
| CHIRP radio read over serial | **Experimental, unverified on hardware** (tested over an emulated UV-5R link only) |
| Radio writes | **Disabled** (approval verified, execution refused until a physical test passes) |
| QDMR DMR hardware reads/writes | **Not implemented** |
| SDR receiver signal sampling/decoder | **Not implemented** |
| Ollama local model tool use | **Not implemented** |
| Plugin system / community compatibility reports | Planned |

## Upstream software

Squawk **does not vendor or falsely represent** these projects as Squawk implementations. Integration plans:

- [CHIRP](https://github.com/kk7ds/chirp) — analog radio drivers (GPLv3 family)
- [QDMR](https://github.com/hmatuschek/qdmr) / `dmrconf` — DMR codeplug functions (GPLv3-or-later)
- [dmrconfig](https://github.com/OpenRTX/dmrconfig) — an alternative DMR path (BSD-3-Clause)
- [SDR++](https://github.com/AlexandreRouma/SDRPlusPlus) — C++ SDR reference/possible integration (GPLv3)
- [SoapySDR](https://github.com/pothosware/SoapySDR) — neutral SDR hardware abstraction (Boost 1.0)
- [Ollama](https://github.com/ollama/ollama) — local model runner (check its specific license and model licenses)

Every integrated backend must record a *pinned tested upstream version*, source attribution, exact license, generated binaries and the hardware/firmware compatibility test evidence.

## Branding

The previously approved Squawk parrot SVG set is included in `public/brand/`, not replaced with a generic icon. See `public/brand/BRAND-README.md`. Before launching publicly, check the Squawk name for conflicts and trademarks.

## License

Squawk starter's original code and documentation: **GPL-3.0-only**, see [LICENSE](LICENSE). Each third-party dependency remains under its own license. An integrated distribution needs a license review, proper notices and corresponding source as required. This is an engineering starter, not legal advice.

## Safety

No autonomous RF transmission or firmware flashing. No direct LLM→shell/USB calls. Radio writes need *device identity + immutable backup + exact diff + deterministic validation + explicit, per-action approval + verified readback*. See `docs/SAFETY.md`.
