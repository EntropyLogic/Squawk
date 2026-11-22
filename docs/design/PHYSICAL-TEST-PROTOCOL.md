# Operator-supervised physical test protocol (Phase 1 gate)

The Phase 1 acceptance gate needs, for **one** radio model:

1. a verified hardware backup;
2. one deliberate, approved write from a single model;
3. a readback that is semantically equivalent;
4. a recovery drill;
5. a compatibility report.

None of this can be done without the hardware in hand. This protocol is what the operator (the project owner) and the developer run together.

**Writes are enabled per model, never globally.** The write path is contract v4 `write_image` plus `policy::WRITE_ALLOWLIST` (APPROVAL-CONTROLLER.md). A model goes on the allowlist only to run step C under supervision, and stays only if C passes.

## Run 1: Baofeng BF-F8HP (2026-11-22, in progress)

| Item | Value |
|---|---|
| Radio | Baofeng BF-F8HP, firmware `N5R340BF8HP-1` (as reported by the read), CHIRP model `Baofeng_BF-F8HP`, 85 memories in use |
| Cable | Prolific PL2303, USB `067b:2303`, `/dev/cu.usbserial-10`. macOS required "Allow accessory to connect" the first time. |
| Computer | macOS 26.5.2 arm64; Squawk `radio-test-baofeng` branch; CHIRP `86e9d31` |
| A.4–A.5 three reads | **PASS**: identical SHA-256 `d475abec6822080be18045cad4336e07f701e73ef956277d409a2405758c8b60` (6,472 bytes) |
| A.6 upstream CHIRP decode | **PASS**: 85 of 85 memories identical (name, receive, transmit, mode) |
| A.7 upstream CHIRP download | **PASS**: byte-identical to Squawk's backup |
| A.8 faults | **PASS** after fixes: radio off → `DISCONNECTED`; cable pulled mid-read → `DISCONNECTED`; port held by another program → `BUSY`. Each time: nothing stored, app usable. Wrong but similar model (UV-5R): first **FAILED** (accepted and stored). The wrong-model check was then added (MODEL-CHECK.md); the re-test with the radio is pending. |
| B plan review | **PASS** (computed by Squawk's core on a copy of the store): 3 memories changed (name; receive tone; made receive-only), 7 bytes in 3 ranges, no findings |
| C write / read-back / recovery | pending (owner present; antenna attached; CHIRP restore drill) |

Problems the owner hit during run 1, all fixed on the branch:
- the model list was invisible in the macOS app;
- read errors were out of view;
- reads needed a typed phrase;
- analog radios looked readable on Digital studio;
- failed reads were not audited;
- the preview button was on another page from the edits.

## Equipment record (fill in before starting)

| Item | Value |
|---|---|
| Radio vendor / model / CHIRP model id | e.g. Baofeng UV-5R / `Baofeng_UV-5R` |
| Hardware revision, serial (kept off-repo; record only the last 4 characters) | |
| Firmware version (as shown by the radio, and as reported by the read) | |
| Programming cable (chipset + USB VID:PID; genuine/clone) | e.g. FTDI FT232R `0403:6001` |
| Computer, OS version, architecture | e.g. macOS 26.5.2 arm64 |
| Squawk commit, CHIRP pin | `86e9d31…` |
| Antenna / dummy load | A dummy load or antenna must be attached even though nothing transmits. Some radios key briefly on power-up or mode changes. |
| Regulatory status | The operator holds an appropriate licence for any TX frequencies already stored in the radio. Squawk does not check this. |

## A. Read and backup verification (no write)

1. Charge the battery fully; disable power saving and any sleep on the computer.
2. Connect the cable, power the radio on, and set it to the state CHIRP documents for cloning.
3. Squawk → My radios → **Find serial ports**. Record the port name and VID:PID shown. **Never guess a port.**
4. Choose the exact model; **Read radio…**; confirm in the dialog (one click since 2026-11-22: the dialog names the exact model and port, and the core still checks them). Record: duration, progress behaviour, backup SHA-256.
5. Repeat the read **twice more** without changing anything on the radio. **Pass:** all three SHA-256 values are identical. If they differ, record which byte ranges differ (some radios include volatile fields); this must be explained before continuing.
6. **Export .img** and open it in upstream CHIRP (same pin if possible). **Pass:** CHIRP shows the same memories as Squawk's decoded profile.
7. Cross-check with upstream: download with upstream CHIRP directly and compare the raw bytes. **Pass:** identical memory region.
8. Faults, each recorded with the normalized error shown:
   - unplug the cable mid-read;
   - read with the radio switched off;
   - read while another program holds the port;
   - choose a wrong but similar model.

   **Pass:** a clear error each time, no retry loop, no backup stored for a failed read, and the app stays usable.

## B. Plan review (no write)

1. Edit the radio profile:
   - rename one memory;
   - change one receive-only memory's tone;
   - make one TX memory receive-only, if the model supports `off`.
2. **Preview write.**
   - Record the plan id, candidate SHA-256, diff rows and findings.
   - **Pass:** only the edited memories appear in the diff.
   - **Pass:** the byte summary is small and plausible.
   - **Pass:** no `verify.*` errors.
3. Approve with the typed phrase. Record the receipt. (Execution still returns `WRITE_DISABLED` in this build.)

## C. Write, readback and recovery (only after A and B are reviewed and writes are enabled for this model)

1. Before writing:
   - confirm the backup from A is exported;
   - confirm upstream CHIRP can upload it (recovery path);
   - **then** run the approved write.
2. Squawk reads the radio back automatically. **Pass:** semantic equivalence. Every memory equals the candidate's decode, and memories outside the plan are byte-identical to the original.
3. Check on the radio itself:
   - the edited memories show on the display;
   - the receive-only memory cannot transmit (PTT shows TX-inhibit; use a dummy load and watch the TX indicator; do not key up on air);
   - the tone change behaves on receive.
4. Recovery drill:
   - restore the exported original with upstream CHIRP following Squawk's restore instructions;
   - read again with Squawk.

   **Pass:** SHA-256 equals the very first backup (or differs only in documented volatile bytes).
5. Write faults:
   - unplug mid-write, on a radio known to tolerate it (CHIRP's documentation and community reports; skip if unknown).

   **Pass:** no retry, `inconclusive` status, recovery guidance shown, and the recovery drill succeeds.

## D. Compatibility report

Copy `docs/compatibility/TEMPLATE.md` to `docs/compatibility/<vendor>-<model>-<firmware>-<os>.md`, fill every field with the evidence above, and attach the hashes, not the images. Only then may this exact combination be marked `squawk-verified` for the operations that passed. Everything else stays `upstream-reference`.

## E. DMR codeplugs with QDMR (Phase 2 gate)

Same rules as A–D, for **one** DMR radio. Writes stay disabled until E.1–E.3 are reviewed. Enabling them is a separate, reviewed change: a `write_codeplug` method for the verified radio key only, never `dmrconf write` with `--init-codeplug`, `--update-device-clock`, `--ignore-limits` or `--auto-enable-*`.

Extra equipment record fields: QDMR radio key (e.g. `gd77`), `dmrconf --version` (must be 0.15.1), firmware (stock or OpenGD77), and whether the radio enumerates as a serial port or as USB HID.

### E.1 Read and backup (no write)

1. Squawk → Digital studio → **Find serial ports**. Record the port and VID:PID. HID radios (GD-77 family on stock firmware) do not appear as serial ports: **stop and record this.** Squawk's read path needs a device-path decision for them before continuing.
2. Choose the exact radio key, **Read radio…**, type the confirmation. Record the duration, the heartbeat behaviour and the backup SHA-256.
3. Read twice more. Binary codeplugs can embed a timestamp (UV390/DM1701 do, at fixed offsets), so compare the **entity views** of the three reads (Preview with no edit must say "no changes"), and record which bytes differ.
4. Export the backup as QDMR YAML and open it in QDMR 0.15.1. **Pass:** the same channels, contacts, group lists, zones and radio IDs as Squawk shows.
5. Faults: unplug mid-read; radio off; another program holding the port; wrong radio key. **Pass:** a clear error each time, no retry, no backup stored, and the app stays usable.

### E.2 Plan review (no write)

1. Edits: rename one channel; change one channel's colour code and time slot; add one talkgroup to an RX group list; make one channel receive-only; swap two channels' positions.
2. **Preview changes.** Record the plan id, candidate SHA-256, entity rows and findings. **Pass:** only the edited entities (plus `order:channels`) appear, and there is no `dmr.drift`, `dmr.count-mismatch` or `dmr.worker-mismatch`. If this radio drifts (it did on D878UV, UV390 and DM1701 when the codeplug started as YAML), record the drifting settings: the plan must be blocked.
3. Approve with the typed phrase and record the receipt (execution still returns `WRITE_DISABLED`).

### E.3 Write, readback and recovery (only after E.1 and E.2 are reviewed and writes are enabled for this radio key)

As in C, with one difference: the readback is compared **entity by entity** with the approved candidate (positional ids aligned), and the recovery drill restores the original backup with upstream QDMR.
