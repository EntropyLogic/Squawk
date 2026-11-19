# CODEX BRIEF — PHASE 2: DMR / QDMR codeplug studio

**Prerequisite:** Phase 1 accepted. **Objective:** a modern DMR editor with device-specific lossless round trips.

1. Pin QDMR/dmrconf version, audit GPL and supported firmware variants; choose supervised CLI or binding only after proof. Evaluate dmrconfig as alternative for specific models.
2. Extend canonical schema with DMR IDs, contacts, groups, RX groups, color codes 0–15, time slots 1/2, zones, channel associations, optional roaming/APRS where *radio supports it*. Unknown vendor fields must survive or block write.
3. Add imports for vendor-appropriate codeplug formats where lawful/supported, quality-of-life editing, validation, searching and cross-model conversion previews; warn of inevitable non-portable settings.
4. Implement read/backup/decoding before any write. Validate revision, capacity, slot/group relationships, contact IDs and radio/firmware constraints.
5. Implement physical write through shared Phase-1 approval/readback controller only after one test radio passes verification. Handle USB device instability and firmware variants with explicit error messages.
6. Add golden roundtrip fixtures, fuzz tests, physical verification tests, safety documentation and compatibility status.

**Acceptance:** one supported DMR radio safely reads, backs up, decodes, edits, encodes, writes with approval, reads back and preserves unknowns; incorrect firmware/image is rejected. Mark every other device unverified.

Branch `phase-2-digital`.
