# Hardware, RF, and AI Safety Policy

**Current invariant:** There are NO firmware flash or TX commands. Radio writes exist for **allowlisted models only** (`policy::WRITE_ALLOWLIST`, pinned by a test; today only the Baofeng BF-F8HP via CHIRP, added for its supervised physical test). Each write requires all of the following:
- a typed human approval bound to every hash of the plan;
- a fresh read that matches the original backup byte for byte;
- one upload with no retry;
- a read-back comparison.

The browser preview cannot write (`canWriteToPhysicalRadio()` stays `false`), and DMR codeplugs cannot be written. Since Phase 4 the Signal lab **receives** from SDRs. Its SoapySDR binding resolves receive functions only: no TX stream, no device-setting writes, no bias-tee or EEPROM access, and the rtl-sdr utilities are never run (`docs/design/SDR-WORKER.md`; enforced by tests).

## Required write transaction in future adapter
1. **Identify** device (vendor/model/hardware/firmware/interface), corroborate identity via supported protocol; assert compatibility evidence and local user selection.
2. **Lock** target device and block parallel IO. Confirm power/cable/driver state; never use guessed port.
3. **Read complete unmodified original**. Store immutable raw image and SHA-256 with timestamp, metadata. Fail closed if backup impossible.
4. **Plan** a canonical profile diff, preserving unknown vendor fields; detect truncation and unsupported fields.
5. **Validate** schema, device-specific capacities/bounds, firmware requirements, radio restrictions. Any high-risk change must explain consequences.
6. **Operator review** exact changes, target identity, backup path/hash, rollback plan, and manually approve a short-lived token bound to target + image hash + profile revision.
7. **Revalidate** all preconditions immediately before write; use a protected worker with explicit timeout/progress and no automatic retry on failure.
8. **Read back** and compare deterministically, report inconclusive states rather than falsely claiming success; archive receipt and status.
9. **Recovery** restore only through deliberate operator action and a documented, model-specific safe procedure.

## AI boundaries
- Model output may only produce typed `read`, `draft`, `validate` or `explain` actions. No raw shell, direct USB, arbitrary network, self-modifying scripts or shell arguments.
- Hardware writes are initiated by a separate **human approval** controller after preview, not by model tool-calls. No unattended approvals.
- Do not automatically infer transmit frequency, offsets, tones, digital ID, time-slot, licensing privileges or legally permissible channels.
  - **Owner-approved exception (ADR-008):** new channels on amateur frequencies default to simplex, or to a repeater's listed input and access tone. The operator is responsible for transmitting only within their privileges.
  - **Limits of the exception:** non-amateur channels stay receive-only. The model never supplies transmit values; the core adds them to assistant proposals only from listed or user-given data. Every transmitting memory is listed in the write preview before a write.
- Assistant may suggest research but must never claim AI guesses have been verified by a live repeater or authoritative regulator without source checking.
- Use adversarial prompt-injection tests, including hostile content embedded in repeater names or radio metadata.
- Sensitive local contacts, callsigns, geographic data and device IDs should stay local unless user explicitly requests and approves external lookup.

## Regulatory boundary
Squawk aids configuration, not authorization. Regulatory rules depend on country, license class, service, equipment certification and use. Never encourage prohibited transmissions; the SDR module defaults to receive-only and cannot transmit in Phase 4.

## Firmware
Flashing, bootloader unlock, custom patches and firmware repair are excluded from initial releases. OpenRTX is a future research reference, not an automatically flashed dependency.

## Failure modes to test
Bad cable disconnect, loss of power, dropped bytes, partial read, mismatched radio model, changed firmware, stale device session, rapid retry, serial port conflict, incompatible codeplug, capacity truncation, unexpected TX, corrupted backup, malicious model output, unexpected network calls and OS sleep during IO.
