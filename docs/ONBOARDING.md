# Developer onboarding

Squawk is a local-first desktop app: React/TypeScript UI, a Tauri 2 shell, and a Rust core that owns storage, policy and adapter supervision. **This build cannot write to radios, flash firmware, transmit, or sample live SDR data.** Read `AGENTS.md` and `docs/SAFETY.md` first.

## 1. Prerequisites

| Tool | Version used for Phase 0 evidence | Notes |
|---|---|---|
| Node.js / npm | 20.20.1 / 10.8.2 (CI uses 22) | |
| Python 3 | 3.14.8 (CI 3.12) | Adapter probes and the protocol simulator use the standard library only |
| Rust | 1.93.1 stable | `brew install rustup && rustup default stable` (Homebrew's rustup is keg-only: add `/opt/homebrew/opt/rustup/bin` to `PATH`) or https://rustup.rs |
| Xcode Command Line Tools | macOS 26.5.2 | `xcode-select --install` |
| Windows/Linux | — | Tauri v2 prerequisites: https://v2.tauri.app/start/prerequisites/ (Linux needs the WebKitGTK 4.1 dev packages) |

Optional: Ollama (the Assistant, Phase 3). For the Signal lab with real hardware (Phase 4), install SoapySDR and the driver for your receiver, e.g. `brew install soapysdr soapyrtlsdr` for RTL-SDR dongles. Without SoapySDR the Signal lab still runs its simulated receiver. Installing `soapysdr` with Homebrew can pull in a newer `python@3.x` and relink `python3`; check `python3 --version` afterwards. **Never `pip install chirp`**: that PyPI name is an unrelated project.

## 2. Run and test

```bash
npm ci
npm run check        # TypeScript
npm run test         # vitest: schema/parser/validator, conformance, repositories, reachability
npm run build
python3 -m unittest discover -s adapters -p "test_*.py"     # probes + simulator
cargo test  --manifest-path src-tauri/Cargo.toml --lib       # store, profile, supervisor, policy
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# Phase 1: pinned upstream CHIRP for the radio worker (user-provisioned, ~10 MB download)
scripts/chirp-dev-setup.sh
python3 -m unittest discover -s adapters/chirp -p "test_*.py"                        # 29 worker tests (~35 s)
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored chirp_integration # 5 end-to-end tests

npm run dev          # browser preview at http://127.0.0.1:1420 (localStorage demo storage)
npm run desktop      # native shell (SQLite store)
```

The native app keeps its database at:

- macOS: `~/Library/Application Support/org.squawk.radio/squawk.sqlite3`
- Windows: `%APPDATA%\org.squawk.radio\squawk.sqlite3`
- Linux: `~/.local/share/org.squawk.radio/squawk.sqlite3`

It is **unencrypted**. Inspect it read-only with `sqlite3 -readonly <path>`. To start fresh, quit Squawk and delete that folder; this also deletes stored backups and history, so export anything you need first.

## 3. Where things live

| Area | Path |
|---|---|
| Profile model, parser, validator (TS) | `src/domain/types.ts`, `profileCodec.ts`, `validation.ts` |
| Same rules, authoritative (Rust) | `src-tauri/src/profile.rs` |
| Shared conformance corpus | `tests/fixtures/profiles/conformance.json` (both suites run it) |
| Storage | `src/services/repository.ts` (UI side), `src-tauri/src/store/` + `src-tauri/migrations/` |
| Adapter contract | `docs/design/ADAPTER-CONTRACT.md`, `schemas/adapter-*.json`, `src-tauri/src/adapters/` |
| Simulator worker (fault injection) | `adapters/sim/` |
| Policy gate | `src-tauri/src/policy.rs`, `docs/design/APPROVAL-CONTROLLER.md` |
| Decisions and evidence | `docs/decisions/ADR-*.md`, `docs/evidence/` |

## 4. Rules that tests enforce

- A profile change touches **all** of: `schemas/profile-v1.schema.json`, `src/domain/*`, `src-tauri/src/profile.rs`, and the conformance corpus. The Ajv equivalence and property tests fail if the schema and code drift.
- New migrations are new files (`0002_*.sql`). Editing a released migration makes every existing database refuse to open (checksum check). That is intentional.
- New Tauri commands must be added to `COMMANDS` in `lib.rs` and to `NATIVE_COMMANDS` in `repository.ts`. Names containing write/flash/transmit/upload/shell/exec/spawn/serial/usb/firmware/worker are rejected by tests in Phase 0.
- Brand SVGs in `public/brand/` are pinned by SHA-256 (`tests/fixtures/brand-sha256.json`). Do not regenerate the manifest to make a test pass.
- Never weaken or skip a safety test to pass a milestone (AGENTS.md).

## 5. Adding an adapter (Phase 1+ preview)

Implement contract v1 as a separate process (see `adapters/sim/sim_worker.py` for a complete reference), add a probe that runs no device commands, record the upstream pin, licence and evidence in an ADR, and add supervisor tests with your worker's fault modes. Support level stays `experimental` until physical evidence is recorded in `docs/TEST-MATRIX.md`.

## 6. Timing in tests

Use monotonic clocks (`time.monotonic()`, `std::time::Instant`, `performance.now()`) for every timeout and duration. This machine's wall clock was observed stepping by minutes during a 2.4 s test (Phase 1), which made `time.time()` deadlines fire early. Wall-clock time is only for timestamps.
