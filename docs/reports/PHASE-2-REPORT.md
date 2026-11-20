# Phase 2 report: DMR codeplug studio (QDMR)

- **Branch:** `phase-2-digital` (from `main` after the Phase 1 and CHIRP-coverage merges). **Not merged; awaiting your review.**
- **Date:** 2026-11-20 · **Machine:** macOS 26.5.2 arm64, Node 20.20.1, Python 3.14.8, Rust 1.93.1 · QDMR `dmrconf` 0.15.1 (Homebrew, installed with your approval) · PyYAML 6.0.3
- **Hardware supplied:** none. No DMR radio, and the Baofeng programming cable has still not appeared on USB. Every physical acceptance gate is **BLOCKED, not passed**. No hardware support is claimed.

## Verdict

The software side of Phase 2 is implemented and verified against **real `dmrconf` 0.15.1**, not mocks. Squawk can:

- import a binary codeplug or a QDMR YAML file for any of QDMR's 26 radio models;
- keep the original as an immutable backup;
- decode it into an editable profile with radio IDs, contacts (including all-call), RX group lists, DMR channel settings and zones A/B;
- edit all of those in a new Digital studio;
- build a write plan that is verified **entity by entity** by the Rust core, against its own decode;
- preview what a codeplug would lose on another radio model;
- record a bound, single-use approval.

**Writing to a radio remains impossible by design**, exactly as in Phase 1: the contract has no write method and execution returns `WRITE_DISABLED`. Reading with `dmrconf read` is implemented behind a typed confirmation, labelled experimental, and untested on hardware.

The most important result is a safety one. **QDMR's re-encoding is not lossless on every radio.** On the D878UV, renaming one channel would also change the backlight duration and add a 2010-second TX timeout. On the UV390 and DM1701 it would change every DMR channel's timeout. Squawk detects this and blocks those plans (screenshot `p2-10`). The GD-77 and OpenGD77 are lossless and their plans pass.

## Acceptance checklist (docs/prompts/PHASE-2.md)

| Item | Status |
|---|---|
| 1. Pin QDMR, audit GPL and firmware variants, choose CLI vs binding after proof; evaluate dmrconfig | **PASS (software)**. dmrconf 0.15.1 executed; supervised CLI chosen (ADR-003); dmrconfig kept as a fallback, not built |
| 2. Schema: DMR IDs, contacts, groups, RX groups, colour codes 0–15, time slots, zones, channel associations; unknown vendor fields survive or block | **PASS**. Profile v3; roaming, APRS, scan lists and vendor blocks are kept verbatim (not editable yet) |
| 3. Imports, editing, validation, search, cross-model conversion previews with non-portable warnings | **PASS** |
| 4. Read/backup/decode before any write; revision, capacity, relationship, contact-ID and radio-constraint validation | **PASS (software)**; physical read BLOCKED |
| 5. Physical write through the shared approval/readback controller after one radio passes | **BLOCKED** (no hardware). Write not implemented by design |
| 6. Golden round trips, fuzz tests, physical tests, safety docs, compatibility status | **PASS** except physical tests (BLOCKED) |
| Acceptance: one DMR radio reads, backs up, decodes, edits, encodes, writes with approval, reads back, preserves unknowns | **BLOCKED**. Everything before the write is done offline |
| Acceptance: incorrect firmware/image rejected | **PASS offline**; identity check on a real read BLOCKED |
| Acceptance: every other device marked unverified | **PASS** |

Gate-by-gate evidence: `docs/TEST-MATRIX.md` § Phase 2.

## What the evidence shows (real numbers)

- **Round trips (worker, 74 tests):** golden round trips on five radios with a Squawk-authored codeplug. Hostile YAML (aliases, billion laughs, deep nesting, oversize input, unknown tags) is rejected without a crash or hang. A source scan confirms the worker can only run `encode`, `decode` and `read`, with an argument allowlist and no shell (`docs/evidence/phase-2/qdmr-worker.md`).
- **End to end (12 tests, real worker + Rust core + store + policy; `core-integration.md`):**
  - A one-channel rename on the GD-77 gives exactly **1 changed entity**, and the plan passes.
  - Making a DMR channel receive-only sets `rxOnly: true` and **keeps the stored TX frequency**; Squawk never derives one.
  - Adding a contact, deleting another, and editing a group list and a channel gives exactly **4 entity rows**, even though deleting a contact renumbers every later contact inside the codeplug.
  - Swapping two channels gives one `order:channels` change and no data changes.
  - Approval: a wrong phrase gives `CONFIRMATION_MISMATCH`; the right phrase records the approval; execute gives `WRITE_DISABLED`; a second execute gives `APPROVAL_USED`.
  - Conversion D878UV → GD-77: the second radio ID would be dropped (the GD-77 holds one), and one channel would lose its radio ID. Nothing is stored.
  - Garbage, malformed or hostile files and a CHIRP model id are rejected, and nothing is stored.
- **Full run** (`docs/evidence/phase-2/test-run.txt`): vitest 159; Rust 84 unit + 17 end-to-end (5 CHIRP, 12 QDMR); QDMR worker 74; probes/simulator 18; CHIRP worker 37; clippy clean; production build OK.

## Defects and surprises found (and what I did)

1. **dmrconf renumbers every entity on each decode** (`ch1`, `cont1`, …); binary codeplugs carry no ids. My first end-to-end run failed on this. Both the worker and the core now align ids by expected position before comparing anything. Without this, every deletion would have looked like drift and been blocked for the wrong reason.
2. **The worker started ordering channels by profile slot** while I was writing the core. I mirrored the exact ordering rule in the core, added a reorder test against the real worker, and removed a warning I had written that claimed QDMR keeps channel order.
3. **Capacity loss is silent in dmrconf.** Encoding two radio IDs for a GD-77 keeps one without an error. The core now blocks on any count mismatch, and conversion previews report it.
4. **Evidence review of the UI:** the entity diff made you hunt through full JSON for the one changed field. It now lists the changed fields (`dmr.name: "SQK DMR TS1" → "SQK RENAMED"`). Finding texts no longer repeat the entity name, and a stale "edits local sample data only" banner was corrected.
5. **Temporary folders leaked (pre-existing since Phase 1).** Worker sessions are killed on close, so the workers' `atexit` cleanup never ran, and the core never removed its per-session folders. A day of test runs had left 704 folders in the system temp directory. Workers now keep their temporary files inside the session folder, the core removes that folder when a session ends, and the tests clean up after themselves. A full run of every suite now leaves 0 behind. I deleted the 704 leftovers after checking they held only test artifacts.
6. **Shared-code hygiene:** the CHIRP service and the new DMR service now share one `service.rs`. The CHIRP service also refuses QDMR-bound profiles, plans and backups (`WRONG_ADAPTER`) rather than relying on the model name failing.

## Decisions I made without asking (please confirm)

- **QDMR is user-installed, not bundled.** Squawk runs the Homebrew `dmrconf` as a separate program and refuses any version but 0.15.1. Bundling it means shipping Qt; that is a release decision.
- **Entity-level verification is the safety rule for DMR.** Any change to something you did not edit blocks the plan, including radio-wide settings. This makes D878UV, UV390 and DM1701 plans unusable today for codeplugs that started as YAML. I chose strict over convenient; a reviewed "accept this specific drift" option would be a later, explicit feature.
- **Write preview, approval, execute and export are shared commands**, dispatched by the adapter stored with the backup, never by what the UI says. The confirmation phrase names codeplug changes: `WRITE <n> CODEPLUG CHANGES TO <model>`.
- **Profile schema v3** adds `radioIds`, `defaultRadioId`, `groupLists`, all-call contacts, `groupListId`/`radioId`/`admit` on channels and `channelIdsB` on zones. v1/v2 profiles migrate on read; your existing database migrates in place (migration 0003, tested on a v2 database).
- **The experimental DMR read is in the UI**, with the same typed confirmation and discovered-port rule as CHIRP reads. It is read-only.

## Commands (full output: `docs/evidence/phase-2/test-run.txt`)

```sh
npm run check && npx vitest run && npm run build
export PATH="/opt/homebrew/opt/rustup/bin:$PATH"
(cd src-tauri && cargo clippy --all-targets && cargo test --lib)
(cd src-tauri && cargo test --lib integration -- --ignored --skip coverage)   # real CHIRP + real dmrconf
~/.cache/squawk/qdmr/venv/bin/python -B -m unittest discover -s adapters/qdmr -p "test_*.py"
python3 -B -m unittest discover -s adapters -p "test_*.py"
python3 -B -m unittest discover -s adapters/chirp -p "test_*.py"
scripts/qdmr-dev-setup.sh    # one-time: private venv with hash-pinned PyYAML, records dmrconf path/version
```

## Screenshots (`docs/evidence/phase-2/screenshots/`)

| File | Shows |
|---|---|
| p2-01 | Browser preview: native-only actions explained; local DMR entities still editable |
| p2-02 | GD-77 codeplug: channels with colour code, time slot, contact, RX group, radio ID, admit |
| p2-03 – p2-06 | Contacts (with all-call), RX group lists, zones A/B, radio IDs |
| p2-07 | Write preview: 1 entity changes, changed field shown, checks passed |
| p2-08, p2-09 | Typed approval; approved but writing still disabled |
| p2-10 | D878UV: QDMR drift in the settings block blocks the plan |
| p2-11 | Conversion preview D878UV → GD-77 |

**Caveat (as in Phase 1):** a native-window screenshot needs Screen Recording permission this terminal does not have. `p2-02`–`p2-11` are Chrome renders with the Tauri IPC **mocked to replay responses recorded from the real core and QDMR worker** (`e2e/*.json`). Each carries a visible "EVIDENCE RENDER" label. `p2-mock-session.json` lists the calls: `write_execute` is never called by the UI, and there were no off-origin requests.

## Changes on this Mac (outside the repo)

- `brew install qdmr` (approved): qdmr 0.15.1 plus 73 dependency formulae (Qt 6). `python3` was not repointed.
- `~/.cache/squawk/qdmr/`: a private virtual environment with PyYAML 6.0.3 and a `DMRCONF` record (path and version).
- Temporary per-session folders under the system temp folder, removed when each session ends. The 704 leftovers from earlier test runs were deleted.

## Open issues

1. **Physical gates (BLOCKED):** no DMR radio. The operator procedure is ready: `docs/design/PHYSICAL-TEST-PROTOCOL.md` § E.
2. **HID radios** (GD-77 family on stock firmware) do not appear as serial ports, so the experimental read cannot target them yet. This needs a device-path decision once a radio is in hand.
3. **QDMR YAML import into a smaller radio** drops what the radio cannot hold, at import time. Today this is visible only through the conversion preview; the import should report it too.
4. **Drift is pinned to dmrconf 0.15.1.** The drift matrix is asserted in tests, so an upgrade will fail loudly; that is intended.
5. Roaming, APRS, scan lists and encryption settings are preserved but not editable.
6. `dmrconf read` error classification is based on stderr text and is untested on hardware.
7. Phase 1 physical protocol A/B (Baofeng) is still waiting for the cable to appear on USB.

## Recommended next step

Review this report and the screenshots. If you accept Phase 2, I will merge `phase-2-digital` and start **Phase 3 (local AI with Ollama)**: typed tool schemas, approvals and adverse-case evaluations, with the assistant still unable to touch radios. Separately, when a DMR radio or the Baofeng cable is connected, I can run the read-only protocol sections (A for the Baofeng, E.1 for a DMR radio) with you.
