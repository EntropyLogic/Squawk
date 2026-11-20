# Immutable original-image backups and data integrity

**Status:** storage layer implemented and tested in Phase 0 (`src-tauri/src/store/`, migration `0001_initial.sql`). The only image producer today is the protocol simulator in tests. No device is read in this build.

## Requirements (from SAFETY.md)

1. Before any change to a radio, the complete, unmodified original image is stored with its SHA-256, a timestamp and metadata. If the backup cannot be made, the operation fails closed.
2. The backup can never be edited or deleted by the application, and corruption is detected before the bytes are ever used.
3. A restore happens only as a deliberate, separately approved operation (Phase 1+).

## Design as implemented

| Concern | Mechanism | Test |
|---|---|---|
| Hash computed by Squawk, not trusted from the worker | The supervisor re-hashes the decoded bytes; `Store::insert_backup` hashes them again and refuses if the producer's hash differs | `backup_refuses_checksum_mismatch…`, `read_faults_are_normalized` |
| Complete image only | The supervisor compares the size with the model's `imageSize`; `PARTIAL_READ` returns nothing to store | `read_faults_are_normalized` (partial) |
| Bounded size | Empty or > 64 MiB images are refused | `backup_refuses_checksum_mismatch_empty_and_oversized_images` |
| Append-only | SQLite triggers `device_backups_no_update` / `_no_delete` abort any UPDATE/DELETE; the app exposes no update/delete API | `backups_store_exact_bytes_and_cannot_be_modified_or_deleted` |
| Self-consistent row | `CHECK (length(image) = size_bytes)`, `CHECK (length(sha256) = 64)` | schema |
| Corruption detected on read | `read_backup` recomputes SHA-256 and returns the bytes only on a match; otherwise `INTEGRITY` | `backup_tampering_is_detected_on_read` (drops the trigger, flips one byte) |
| Provenance | adapter id/version, upstream version, vendor, model, firmware, source (`device-read` / `file-import` / `simulator`), device link, UTC timestamp | schema |
| Audit | Every stored backup appends `backup.store` (hash, size, adapter, source, model) to the hash-chained journal | `audit_chain_is_append_only…` |
| Durability | `journal_mode=WAL`, `synchronous=FULL`, each write in an IMMEDIATE transaction | — |

## What this does *not* protect against (stated honestly)

- **Someone with file access.** They can drop triggers or delete the database. Integrity is *tamper-evident*, not tamper-proof: altered rows fail SHA-256 or hash-chain verification, but deleted backups are simply gone. Mitigation **implemented in Phase 1**: every original image is first written as a content-addressed, read-only file `backups/<sha256>.img` next to the database. The DB row is only created after the mirror exists (fail closed; tests `backups_are_mirrored_as_read_only_content_addressed_files`, `backup_is_refused_when_mirror_cannot_be_written`). Users can export any backup as a CHIRP-loadable `.img`, with model-specific restore instructions (My radios → Export .img).
- **Tail truncation of the audit journal.** Removing the newest entries leaves a valid shorter chain. Planned mitigation: store the chain head in a separate file and in each exported backup manifest.
- **Encryption at rest.** Not offered. The UI and docs say "stored unencrypted". Encrypting contacts or callsigns, if added later, needs OS keychain integration and is out of Phase 0 scope.

## Profile revisions

Profile edits update a normalized "head" (channels, contacts, zones in integer hertz). Explicit snapshots, approved assistant changes and imports freeze an immutable `profile_revisions` row containing canonical JSON (keys sorted recursively) and its SHA-256. `load_revision` re-hashes and re-validates before returning. Saving the head requires the caller's expected head revision (optimistic concurrency), so a stale editor or a stale approval can never silently overwrite newer data (`REVISION_CONFLICT`).

## Backup flow for Phase 1 (target)

```text
discover → user selects exact port + model → capabilities(model) → read_image
  → supervisor checks: base64, size == imageSize, SHA-256, identity.model == selected
  → Store::insert_backup (re-hash, immutable row, audit)        ← fail closed if any step fails
  → read-only file mirror backups/<sha256>.img + export prompt (Phase 1)
  → decode → validate → profile import (revision actor = import)
```

Only after the backup row exists (and is re-read and re-verified) may the approval controller even be asked about a write.
