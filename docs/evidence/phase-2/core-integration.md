# Phase 2 evidence: Rust core + QDMR worker, end to end (offline)

- **Date:** 2026-11-20 · macOS 26.5.2 arm64 · QDMR `dmrconf` 0.15.1 (Homebrew) · PyYAML 6.0.3
- **No radio hardware was used.** Every physical gate is **BLOCKED, not passed**. Writes return `WRITE_DISABLED`; the adapter contract has no write method.
- Worker-level evidence (74 tests, drift per radio, hostile YAML, safety scans): [`qdmr-worker.md`](qdmr-worker.md). Spike: [`qdmr-spike.md`](qdmr-spike.md). Full test output: [`test-run.txt`](test-run.txt).

## What runs end to end

`src-tauri/src/dmr_integration_tests.rs` drives `DmrService` exactly as the Tauri commands do, with the real worker and `dmrconf`. Responses are recorded in [`e2e/`](e2e/) (personal paths scrubbed; the radio IDs are fictional fixture values).

| Test | Result |
|---|---|
| Status, models and capabilities: contract v3, 26 `qdmr:` models, write/firmware/transmit `disabled`, unknown model → `UNSUPPORTED` | PASS |
| Import of the Squawk fixture for GD-77: immutable backup (byte-for-byte), profile v3 with radio ID, default radio ID, all-call, group lists, receive-only channel, zone B | PASS |
| No edit → "no changes", no plan | PASS |
| Rename one channel on GD-77 → exactly one changed entity, plan not blocked; wrong phrase → `CONFIRMATION_MISMATCH`; approve → execute → `WRITE_DISABLED`; second execute → `APPROVAL_USED` | PASS |
| Make a DMR channel receive-only → `rxOnly: true` with the stored TX frequency kept (never derived) | PASS |
| Add a contact, delete another (renumbers later contacts), edit a group list and a channel → exactly 4 entity rows; renumbering is not reported as drift | PASS |
| Swap two channels' slots → one `order:channels` row, no data change, not blocked | PASS |
| Drift matrix (same rename, codeplug imported from YAML): GD-77, OpenGD77 pass; **D878UV, UV390, DM1701 blocked** with `dmr.drift` (asserted, so a QDMR behaviour change is noticed) | PASS |
| Hostile or wrong input (garbage, YAML aliases, malformed lists, a CHIRP model id) → rejected, nothing stored | PASS |
| Read with a wrong phrase → `CONFIRMATION_MISMATCH`; a port not from discovery → `DEVICE_NOT_FOUND`; nothing stored | PASS |
| Conversion preview D878UV → GD-77: second radio ID dropped (`dmr.count-mismatch`), one channel loses its radio ID, settings differ; nothing stored | PASS |
| Export is QDMR YAML; the CHIRP service refuses a QDMR profile and backup (`WRONG_ADAPTER`) | PASS |

### Observed drift (the reason verification is entity-level)

From `e2e/dmr-preview-drift-d878uv.json`: the user renamed one channel, and QDMR re-encoding would also change

```text
settings:  anytone.displaySettings.backlightDurationRX: "infinite" -> "239 s",  tot: (absent) -> "2010 s"
```

The plan is stored as **blocking** and has no confirmation phrase, so it cannot be approved. On UV390 and DM1701 every DMR channel's `timeout` changes as well.

## Findings that changed the design

1. **Entity ids are positional.** `dmrconf decode` names entities `ch1`, `cont1`, … by position, so ids from a YAML file do not survive, and a deletion renumbers later entities. The worker and the core both align ids by expected position before comparing (`docs/design/QDMR-WORKER.md`). Without this, every deletion would have looked like drift.
2. **The worker orders channels by profile slot.** The core reproduces the same ordering for alignment and reports a reorder as an `order:channels` change.
3. **Capacity differs per radio.** GD-77 holds one radio ID; OpenGD77 drops radio IDs no channel uses. Count mismatches block write plans and are reported in conversion previews.
4. **QDMR YAML import goes through the radio's binary format**, so anything the chosen radio cannot hold is dropped at import. This is reported only through the conversion preview today (open issue).

## UI evidence

[`screenshots/`](screenshots/): `p2-01` is a plain browser render. `p2-02` to `p2-11` use a **mocked** Tauri IPC that replays the recorded core responses above; each image carries a visible "EVIDENCE RENDER" label. `p2-mock-session.json` lists the IPC calls made and confirms there were no off-origin requests.

| Screenshot | Shows |
|---|---|
| p2-01 | Browser preview: native-only actions explained; the local profile's DMR entities are still editable |
| p2-02 – p2-06 | GD-77 codeplug: channels (CC, TS, contact, RX group, radio ID, admit), contacts, RX group lists, zones A/B, radio IDs |
| p2-07 | Write preview: one entity changes, with the changed field (`dmr.name`) and the exact stored data |
| p2-08, p2-09 | Typed approval, then approved but writing still disabled |
| p2-10 | D878UV: QDMR drift in the settings block blocks the plan |
| p2-11 | Conversion preview D878UV → GD-77 |

A native-window screenshot is still blocked (no Screen Recording permission for the agent's terminal), as in Phase 1.
