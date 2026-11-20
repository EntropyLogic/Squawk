# Operator-supervised physical test protocol (Phase 1 gate)

The Phase 1 acceptance gate needs, for **one** radio model:

1. a verified hardware backup;
2. one deliberate, approved write from a single model;
3. a readback that is semantically equivalent;
4. a recovery drill;
5. a compatibility report.

None of this can be done without the hardware in hand. This protocol is what the operator (the project owner) and the developer run together.

**Writes stay disabled in the code until steps A–C pass and the results are reviewed.** Enabling them is a separate, reviewed change: add a contract-v3 `write_image` method, flip `HARDWARE_WRITES_ENABLED` for the verified model only, and add the tests listed in APPROVAL-CONTROLLER.md.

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
4. Choose the exact model; **Read radio…**; type the confirmation. Record: duration, progress behaviour, backup SHA-256.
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
