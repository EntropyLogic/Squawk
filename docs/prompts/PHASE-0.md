# CODEX BRIEF — PHASE 0: Foundation & integration proof

**Objective:** turn this starter into a robust desktop foundation with safe adapter contracts, test harness, clear state separation, and a real data store. No physical writes.

## Work packages
1. Audit current React/Tauri setup; run and fix check/test/build and native launch. Confirm no hardware IO, no hidden network calls and correct approved parrot brand.
2. Introduce SQLite with versioned migrations and repositories for devices, profiles, contacts, zones, immutable binary backups, profile revisions, and operation audit log. Move demo browser storage behind a platform repository; preserve demo mode in browser.
3. Formalize `schemas/profile-v1.schema.json`, adapter capability interface, events, errors, timeouts, cancellations and versioning. Require null TX for receive-only memories.
4. Run **read-only** CHIRP `chirpc` spike in a separate harness, QDMR/dmrconf read-only spike, and SDR++/SoapySDR hardware discovery spike using installed/upstream tools. Record installed versions, portability, licensing, outputs. Skip physical claims if no hardware.
5. Add unit/property/integration tests, fixtures, stub worker process protocol, adapter fault simulations (disconnect, wrong model, partial binary, invalid DMR IDs). Normalize errors for UI.
6. Design unmodifiable original image backup and SHA-256; plan an approval controller; plan hardware permission strategy per OS without enabling writes.
7. Add onboarding documentation and signed-build plans for macOS, Windows, Linux; do not ship broad USB privileges.

## Acceptance gates
- Local UI + native app launches and passes automated tests on development OS.
- Persistent schema migrations, read/write tests on storage **not hardware**, backups are immutable with checksums.
- Adapter contract validates hostile input, supports cancellation and timeouts.
- No hardware write / firmware / transmit command is reachable.
- Integration decision record CHIRP/QDMR/SDR++ includes actual CLI/library capability evidence and license risk notes; unknowns listed.
- `docs/TEST-MATRIX.md` updated; user-visible demo/live labels remain honest.

## Branch and handoff
Branch `phase-0-foundation`; report exact test commands and blockers. Do not merge until review.
