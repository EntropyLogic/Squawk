# Phase 1 report: CHIRP analog programming

- **Branch:** `phase-1-analog` (from `main` after the Phase 0 merge). **Not merged; awaiting your review.**
- **Date:** 2026-11-19 · **Machine:** macOS 26.5.2 arm64, Node 20.20.1, Python 3.14.8, Rust 1.93.1, CHIRP pin `86e9d31`
- **Hardware supplied:** none. Every physical acceptance gate is **BLOCKED, not passed**. No hardware support is claimed.

## Verdict

The software side of Phase 1 is implemented and verified against **real upstream CHIRP drivers**, not mocks. Squawk can:

- import a CHIRP image;
- store the original immutably;
- decode it into an editable radio profile;
- compute a write plan that changes only what you edited;
- prove that independently;
- record a bound, expiring approval.

**Writing to a radio remains deliberately impossible**: the brief only allows the write worker after an operator-supervised physical test, and no radio was available. Reading over serial is implemented and passes an emulated UV-5R link. It is labelled experimental and is unverified on real hardware.

## Acceptance checklist (docs/prompts/PHASE-1.md)

| Item | Status |
|---|---|
| 1. Pinned CHIRP, API and GPL review, supervised worker (discover, identify, capabilities, read, decode, progress, errors), no writes | **PASS (software)**; physical read BLOCKED |
| 2. Immutable original backups with hashes and restore instructions; no editing without a backup; raw data and unknown fields kept | **PASS** |
| 3. Normalized analog channels; tone, offset and device validation; capacity checks; no TX inference; explicit TX gets advanced review | **PASS** |
| 4. Read vs import, field-level diff, write preview, Rust authorization bound to identity, hash, revision and time, manual approval, AI stops at plans | **PASS (software)**. Device re-identification at execution needs hardware |
| 5. Write worker + readback after simulations and a physical test | **BLOCKED**. Simulations done; write not implemented by design |
| 6. Disconnect, busy port, transient errors, power-loss planning, stale identity, incompatible image, timeout, cancellation | **PASS over emulator and simulator**; physical BLOCKED |
| Acceptance: verified hardware backup, approved single-model write, readback equivalence, recovery drill, compatibility report | **BLOCKED** (protocol and template ready) |
| Safe-failure screenshots, changelog | **PASS** |

Gate-by-gate evidence: `docs/TEST-MATRIX.md` § Phase 1.

## What the evidence shows (real numbers)

- **Worker vs upstream images:** UV-5R, FT-60, TK-272G and DJ596 test images decoded in place, with SHA-256 unchanged afterwards.
- **Serial path:** CHIRP's own UV-5R driver, run by the worker over a real pseudo-terminal against the test-only emulator, downloaded **6472 bytes, byte-identical** to the upstream image's radio memory. The cable-pull, silent-radio, garbage, stall, wrong-ident, busy-port and cancel faults all return normalized errors without retrying.
- **Write preview** (UV-5R, three edits: rename, make memory 0 receive-only, add an RX tone):
  - 2 memories change, 12 bytes in 3 ranges.
  - Memory 0's duplex goes `""` (simplex: transmits) → `off`.
  - The RX-only tone becomes CHIRP `Cross`/`->Tone`.
  - Every untouched memory was verified identical after an independent decode.
  - (`docs/evidence/phase-1/e2e/uv5r-preview.json`)
- **Safety on an incapable radio:** the Alinco DJ596 cannot store receive-only memories. Asking for one produced **two independent blocking findings**: the worker's "radio cannot store receive-only memories" and the core's `verify.rx-only-lost`. Approval was refused with `PLAN_BLOCKED`.
- **Approval:**
  - A wrong phrase gives `CONFIRMATION_MISMATCH`.
  - The correct phrase records an approval bound to 9 fields.
  - Execute verifies the approval, then returns `WRITE_DISABLED`; a second execute gives `APPROVAL_USED`.
  - Editing the profile after a preview makes approval fail with `REVISION_CONFLICT`.
  - Every step is in the hash-chained audit log, and the chain verifies intact.
- **Real database upgrade:** the Phase 0 database on this Mac was migrated v1 → v2 in place on first launch. Channels, zones, history and audit were preserved; `foreign_key_check` and `integrity_check` are clean (`evidence/phase-1/native-upgrade.md`).

## Defects found and fixed

1. **Flaky Python tests (root-caused).** Test deadlines used `time.time()`. This Mac's wall clock steps: one failing run measured **438 s inside a 2.4 s test**. Switching to monotonic clocks took the stall test from about 1 in 12 failing to **0 in 40**. I also fixed a harness `readline()` that could hang forever, and an emulator busy-spin on `EIO`.
2. **Startup race.** Under React StrictMode (dev), two concurrent first loads both tried to seed the starter profile; the loser showed a false "Storage unavailable" error. It now adopts the stored profile. Regression test added.
3. **Envelope/contract confusion.** I bumped `CONTRACT_VERSION` to 2, which also changed the wire envelope `v`. All 15 supervisor tests failed immediately and I fixed it before committing: `ENVELOPE_VERSION` stays 1.
4. **UI found during evidence review.** Empty values in the diff rendered as blanks, hiding CHIRP's simplex `""`. A list of 37 identical TX warnings is now grouped with a count.
5. **Store semantics.** Loading a profile no longer fails as "integrity" when rules tighten between schema versions (for example a v1 non-standard tone). Structure is still guaranteed by CHECK constraints and fail-closed enum parsing; the semantic findings are shown to the user instead.

## Decisions I made without asking (please confirm)

- **CHIRP is user-provisioned, not bundled.** The setup script verifies the pinned tarball and hash-pins `pyserial`. Bundling is a release-packaging decision, and the provenance of 16 header-less files is still open.
- **Writes are not implemented at all**, rather than implemented and disabled. The brief orders the write worker after the physical test.
- **Serial read is enabled in the native UI** as experimental. It needs the exact typed phrase `READ <model> FROM <port>`, and the port must come from the latest discovery. It is read-only.
- **Profile schema v2.** Device-neutral `txSquelch`/`rxSquelch` (50 standard CTCSS tones, 104 DCS codes), `slot`, `scanSkip` and analog modes. The v1 `toneHz` field migrates to `txSquelch`.

## Commands (full output: `docs/evidence/phase-1/test-run.txt`)

```text
npm run check / test / build                                               → pass; vitest 127
python3 -m unittest discover -s adapters -p "test_*.py"                    → 18 OK
scripts/chirp-dev-setup.sh                                                 → pinned CHIRP + venv (53 MB in ~/.cache/squawk/chirp)
python3 -m unittest discover -s adapters/chirp -p "test_*.py"              → 29 OK (~33 s)
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --include-ignored → 70 passed (65 unit + 5 E2E with real CHIRP)
cargo clippy … --all-targets -- -D warnings                                → clean
npm run desktop                                                            → launched; DB migrated v1 → v2
```

## Screenshots (`docs/evidence/phase-1/screenshots/`)

| File | What it shows |
|---|---|
| `p1-01` | Browser preview: My radios explains that the native app is required; all controls disabled |
| `p1-02` | CHIRP ready (pin, licence, contract v2), immutable backup listed, bound radio profile |
| `p1-03` | Write preview: diff, byte summary, "Checks passed", **Write to radio (disabled in this build)** |
| `p1-04`, `p1-05` | Approval dialog: confirm disabled until the exact phrase is typed |
| `p1-06` | Approved, with the write still disabled |
| `p1-07` | Library editing the radio profile (slot, mode and tone columns, TX review) |
| `p1-08` | Advanced TX dialog |
| `p1-09` | Blocked plan (RX-only on a radio without `off`) |

**Caveat:** the native webview can't be driven from here, and a native screenshot needs Screen Recording permission this terminal doesn't have. So `p1-02`–`p1-09` are Chrome renders with the Tauri IPC **mocked to replay responses recorded from the real core and CHIRP worker** (`e2e/*.json`), and each image carries a visible "EVIDENCE RENDER" label. In `p1-09`, the preview response comes from the DJ596 test, while the surrounding lists come from the UV-5R session. The mocked model list contains only 2 models; the real list has 574.

## Changes on this Mac (outside the repo)

- `~/.cache/squawk/chirp/86e9d31…/`: pinned CHIRP source and venv (53 MB). Delete it to remove.
- `~/Library/Application Support/org.squawk.radio/squawk.sqlite3`: migrated to schema v2. A pre-upgrade copy is in the session scratch directory.
- No new Homebrew packages in Phase 1.

## Open issues

1. **Physical gates need hardware.** One CHIRP-supported clone-mode radio, a known-good programming cable, a dummy load, and you as operator, following `docs/design/PHYSICAL-TEST-PROTOCOL.md`. A Baofeng UV-5R-family radio is the natural first target: the emulator already speaks its protocol.
2. **Worker path is dev-only.** It resolves from the source tree (`CARGO_MANIFEST_DIR`), so release bundles need it shipped as a Tauri resource, and CHIRP packaging needs a decision.
3. **Firmware identity** is only reported for the UV-5R driver family. Device re-identification at execution time is designed but needs hardware.
4. **Windows and Linux** are untested (pty emulator tests are POSIX-only). CI has never run (no remote).
5. **QDMR install approval** is still pending for Phase 2.
6. Squelch editing in the library covers CTCSS; DCS values are shown and preserved but not editable there yet.

## Recommended next step

Choose one, or both in parallel:

- **Finish Phase 1 physically.** Tell me the radio, cable and firmware you have, and we run protocol sections A–B together. Writes only get enabled, for that one model, after A–B pass and you review them.
- **Start Phase 2 (DMR) software.** This needs your approval for `brew install qdmr` (Qt stack). The same pattern (worker, backup, preview, blocked writes) carries over.
