# Phase 0 report: Foundation & integration proof

- **Branch:** `phase-0-foundation` (10 commits on top of the `main` baseline `c4d14dd`). **Not merged; awaiting your review.**
- **Date:** 2026-11-19 · **Machine:** macOS 26.5.2 arm64, Node 20.20.1, Python 3.14.8, Rust 1.93.1
- **Hardware supplied:** none. Every physical gate is **BLOCKED, not passed**.

## Verdict

All Phase 0 **software** acceptance gates pass on macOS arm64, with evidence. Two gaps remain:

1. **No hardware**, so the planned real CHIRP read, DMR read and SDR discovery on devices did not happen.
2. **QDMR's `dmrconf` was not executed.** There is no upstream macOS binary, and the Homebrew route installs a 56-formula Qt stack, which I did not do without your approval.

No hardware write, firmware or transmit path exists, in code or in the UI.

## Acceptance checklist (from `docs/prompts/PHASE-0.md`)

| Gate | Status |
|---|---|
| Local UI + native app launch and pass automated tests on the development OS | **PASS**: 166 automated tests (vitest 106, Python 16, Rust 44), clippy clean; the native app launched and round-tripped through SQLite |
| Persistent schema migrations; storage read/write tests (not hardware); immutable backups with checksums | **PASS** |
| Adapter contract validates hostile input, supports cancellation and timeouts | **PASS**, against a simulator and hostile test workers only |
| No hardware write / firmware / transmit command reachable | **PASS** |
| Integration decision records with actual CLI/library evidence, licence risks and unknowns | **PASS** for CHIRP, SoapySDR and Ollama; **QDMR: source review only, execution BLOCKED** |
| `TEST-MATRIX.md` updated; demo/live labels honest | **PASS** |
| Physical read spikes (ARCHITECTURE "First proof") | **BLOCKED**: no hardware |
| Windows / Linux native launch | **NOT TESTED** |

## Work packages

| WP | Delivered | Key files |
|---|---|---|
| 1 Audit, fix, launch | Baseline passed as delivered. Lockfile committed and CI switched to `npm ci`. Native app built and launched. No network calls (browser: 27 requests, 0 off-origin; native core: no sockets). Brand SVGs pinned by SHA-256. | `.github/workflows/ci.yml`, `tests/reachability.test.ts`, `tests/fixtures/brand-sha256.json` |
| 2 SQLite + repositories | Bundled SQLite with checksummed, transactional migrations. Normalized profile head in integer hertz with safety CHECKs. Immutable revisions, backups and a hash-chained audit log. Devices store only a salted serial fingerprint. The browser keeps localStorage behind the same `ProfileRepository`, labelled as unencrypted demo storage. | `src-tauri/migrations/0001_initial.sql`, `src-tauri/src/store/`, `src/services/repository.ts` |
| 3 Schema, contract, errors, versioning | Strict parser plus validator in both TS and Rust, held to one 43-case corpus, an Ajv equivalence test and fast-check properties. The schema requires an explicit `txMHz: null` and forbids TX on assistant drafts. Adapter protocol v1, a 20-code shared error catalogue, events, timeouts, cancellation and versioning rules. | `schemas/*.json`, `src/domain/profileCodec.ts`, `src/domain/validation.ts`, `src-tauri/src/profile.rs`, `src-tauri/src/adapters/`, `docs/design/ADAPTER-CONTRACT.md` |
| 4 Integration spikes | CHIRP, QDMR, SoapySDR/SDR++ and Ollama investigated read-only; raw evidence and ADRs. | `docs/evidence/phase-0/spikes/`, `docs/decisions/ADR-002…006` |
| 5 Tests, fixtures, simulator, fault injection | Python protocol simulator with 17 fault modes (disconnect, wrong model, partial binary, invalid DMR IDs, hang, crash, garbage, oversized, spoofed codes…). 16 supervisor tests against real child processes. UI error normalization. | `adapters/sim/`, `src-tauri/src/adapters/supervisor_tests.rs`, `src/domain/adapterErrors.ts` |
| 6 Backup, approval, permissions design | Immutable-backup design (implemented storage side). Approval-controller spec with token binding fields. Per-OS permission plan. Policy gate denies everything. | `docs/design/BACKUPS.md`, `APPROVAL-CONTROLLER.md`, `HARDWARE-PERMISSIONS.md`, `src-tauri/src/policy.rs` |
| 7 Onboarding + signing plans | Developer onboarding and macOS/Windows/Linux signing and notarization plan; no broad USB privileges. | `docs/ONBOARDING.md`, `docs/RELEASE-SIGNING.md` |

## Integration decisions (provisional unless noted)

| Area | Decision | Basis |
|---|---|---|
| Stack (ADR-001) | **Accepted:** Tauri 2 + React/TS + authoritative Rust core | Built, launched and tested |
| CHIRP (ADR-002) | **Supervised Python worker** importing `chirp.drivers`; `chirpc` rejected as an API | 363/380 upstream test images decoded read-only. `chirpc` problems: repr-only output, silent `~/.chirp/debug.log` redirection, `--set-mem-freq 162.55` stored 160 Hz, cannot set receive-only |
| DMR (ADR-003) | **`dmrconf` subprocess**, pending execution evidence | Source review of v0.15.1: 19 offline encode/decode models; risky flags such as `--update-device-clock` |
| SDR (ADR-004) | **Native SoapySDR receive-only worker**; SDR++ optional companion | SoapySDR discovery runs (no devices found). SDR++ nightly is unsigned, and its server binds `0.0.0.0` without authentication |
| Store (ADR-005) | **Implemented:** bundled SQLite | Tests plus native round trip |
| Local AI (ADR-006) | Ollama on loopback, schema-constrained output re-validated in Rust, **cloud models rejected** | One constrained `llama3.2` request validated. A remote `:cloud` model appears in the same local list |

## Defects found and fixed (in scope)

1. **The app crashed and stayed broken on malformed demo data in browser storage.** Baseline `getProfile()` accepted any object with `schemaVersion: 1` and a `channels` array. Reproduced: `validateProfile` throws `TypeError` on `{"schemaVersion":1,"channels":[]}` and on a channel without a name, during render, and again on every reload. Fixed with the strict parser; corrupt data is ignored (not deleted), with a notice. Covered by `tests/repository.test.ts`.
2. **Browser storage errors were uncaught** (`saveBackup`/`resetProfile` with blocked or full storage). The repository now never throws.
3. **Snapshot list was unvalidated JSON.** It is now parsed and malformed entries are dropped.
4. **Schema and code disagreed.** For example, the schema accepted whitespace-only names, DMR channels without colour code or slot, unbounded contact names and space-separated date-times, and dangling contact references on non-DMR channels went unchecked. They now agree, enforced by an equivalence test with 6 verified mutations.
5. **The CHIRP probe trusted `find_spec("chirp")`**, which matches an unrelated PyPI package. It now checks the upstream package layout.
6. **CI** used `npm install` without a lockfile and did not test Rust. It now uses `npm ci` and adds a macOS core job with `cargo test` and clippy `-D warnings`. CI has **not run yet** (no remote).

## Commands run (full output in `docs/evidence/phase-0/test-run.txt`)

```text
npm ci && npm run check && npm run test && npm run build                 → pass; vitest 106/106
python3 -m unittest discover -s adapters -p "test_*.py"                   → 16 tests OK
cargo test --manifest-path src-tauri/Cargo.toml --lib                     → 44 passed
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings → clean
npm run desktop                                                           → native app launched; see native-launch.md
```

## Screenshots

`docs/evidence/phase-0/screenshots/`: 10 browser-preview pages (overview, radios, library, digital, signal lab, assistant, assistant review gate, compatibility, settings, snapshot notice), plus `browser-network-log.json`. **The native window screenshot is BLOCKED**: the agent's terminal lacks macOS Screen Recording permission, and I did not work around it. Native launch is evidenced by the database contents and process inspection instead.

## Hardware evidence

None. No device was attached, so no hardware support is claimed. The device-image storage path was proven with the simulator's fictional `SIM-UV1` image (SHA-256 `af286929…afc9b`), which says nothing about any real radio.

## Changes made to this Mac (outside the repo)

- `brew install rustup` → Rust stable 1.93.1 + clippy (user-level, keg-only).
- `brew install soapysdr librtlsdr soapyrtlsdr`, made by the spike fork. This pulled in `python@3.15` and repointed `python3`; it was relinked, and `python3` is 3.14.8 again.
- The native dev run created `~/Library/Application Support/org.squawk.radio/` (one starter profile). Delete the folder to reset.
- CHIRP created `~/.chirp/debug.log` during the spike; the fork removed it.
- Downloads (CHIRP source, SDR++ zip, test images) and `playwright-core` live only in the session scratch directory.

## Notes on the branch history

- Commit `677ec50` also contains the spike fork's in-progress `adapters/*/probe.py` and `adapters/test_probes.py` changes. They were reviewed and tested afterwards (16 Python tests pass); their READMEs landed in `55e1004`.
- Commit `1bde778`'s message says 17 supervisor tests; the correct count is 16.
- `7fb702a` removed an accidentally committed `tsconfig.tsbuildinfo`.

## Open issues

1. **Hardware for physical gates.** At minimum one CHIRP-supported analog radio with a known-good programming cable for Phase 1, one QDMR-supported DMR radio for Phase 2, and one RTL-SDR for Phase 4. Firmware and cable details must be recorded.
2. **QDMR execution.** It needs your decision: approve `brew install qdmr` (56 dependencies, Qt 6), or build `dmrconf` only.
3. **CHIRP distribution.** User-installed versus bundled pinned build. Bundling requires resolving provenance of 16 header-less files.
4. **Windows and Linux** native builds are untested; the Linux CI job needs WebKitGTK packages.
5. **CI** has never run (no remote).
6. **Storage limits.** It is tamper-evident, not tamper-proof; there is no encryption at rest; the read-only file mirror of backups and the audit-chain anchoring are planned for Phase 1.
7. **Pre-existing UI quirks left as they were** (out of Phase 0 scope): clearing a frequency field sets it to 0 (flagged by validation, not saved natively); every keystroke bumps the profile revision; Signal Lab is a static illustration (labelled).
8. **SDR++ execution** was blocked by this session's permission policy; only bundle and source inspection were done.

## Recommended next phase

**Phase 1: CHIRP analog (`docs/prompts/PHASE-1.md`), only after you accept this report and supply or name the target radio, cable and firmware.** Suggested order:

1. Pin CHIRP `86e9d31` or a newer reviewed commit, and decide on distribution.
2. Build the CHIRP worker for contract v1 (`probe/capabilities/discover/read_image/decode`), mirroring `adapters/sim`, with `CHIRP_TESTENV=1` and a Squawk-owned HOME.
3. Add read-only file mirroring of backups and an export prompt.
4. Run the **operator-supervised physical read** on your radio. This is the first real hardware evidence.
5. Only then add encode, diff and the approval controller's tests, and finally a single-model approved write with readback and a recovery drill.

Physical acceptance cannot be marked passed without the radio in hand.
