# ADR-005 — Local store: SQLite (bundled) with immutable image snapshots

- **Status:** Accepted and implemented in Phase 0 (D-005)
- **Date:** 2026-11-19
- **Design:** `docs/design/BACKUPS.md`; schema `src-tauri/migrations/0001_initial.sql`

## Decision

- `rusqlite 0.43` with the `bundled` feature (SQLite compiled in, identical on all OSes; no system library dependency). WAL journal, `synchronous=FULL`, foreign keys on, `trusted_schema=off`.
- Ordered, checksummed, transactional migrations. A database from a newer build, or with an edited migration, is refused rather than guessed at.
- Normalized head tables (channels, contacts, zones, zone membership) with **integer hertz**, and CHECK constraints that duplicate the core safety rules: assistant drafts must have NULL TX, DMR rows need a colour code and slot, DMR IDs are 1–16777215, and enums are constrained.
- Append-only `profile_revisions`, `device_backups` and a hash-chained `audit_log`, guarded by triggers and verified by SHA-256 on read.
- Devices keep a salted serial fingerprint, never the raw serial.
- The browser preview keeps localStorage behind the same `ProfileRepository` interface, clearly labelled as unencrypted demo storage.

## Alternatives considered

- **Keep JSON files / localStorage:** no transactions, no constraints, no concurrency control. Rejected.
- **SQLite in the webview (sql.js/WASM):** puts the store on the untrusted side of the boundary. Rejected.
- **System SQLite:** version skew across OSes. Rejected in favour of bundled.

## Consequences and limits

- Tamper-evident, not tamper-proof (file access can drop triggers). Mitigations are planned in BACKUPS.md.
- No encryption at rest; the UI says so.
- Every keystroke edit updates the head after a 400 ms debounce. Only explicit snapshots, imports and approved changes create immutable revisions, so history stays meaningful.
