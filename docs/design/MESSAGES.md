# Squawk Messages (Meshtastic)

Status: built and tested against the simulated mesh. **Not verified with a physical node.** See "Hardware acceptance" below.

Decision record: [ADR-009](../decisions/ADR-009-meshtastic-messaging.md). Screenshots: [`docs/evidence/messages/`](../evidence/messages/).

Messages is a familiar inbox for a Meshtastic node: conversations on the left, the thread in the middle, details on the right. It keeps Meshtastic's real behaviour. Groups are channels with shared keys. Delivery states say only what the mesh reported. People are "heard", never "online".

## Pieces

```
React UI (src/messages/*)          MeshClient (src/services/mesh.ts)
        │  Tauri commands (mesh_*), "mesh-event" events
        ▼
Rust core: MeshService (src-tauri/src/mesh/mod.rs)
        │  ── SQLite: mesh_* tables (store/mesh.rs, migration 0007)
        │  JSON lines over stdio, mesh-protocol v1
        ▼
MeshWorker supervisor (mesh/worker.rs)
        ▼
adapters/meshtastic/meshtastic_worker.py
   SerialSession  → official meshtastic.SerialInterface (USB)
   SimSession     → deterministic simulated mesh (standard library only)
```

### Worker

The worker is a separate Python process.

- **Library.** It uses the official Meshtastic client, pinned at 2.7.11 (GPL-3.0-only). The library is installed per user by `scripts/meshtastic-dev-setup.sh` into `~/.cache/squawk/meshtastic/2.7.11/venv` from `adapters/meshtastic/requirements.lock`. It is not vendored.
- **Interpreter.** The core looks for it in this order:
  1. `SQUAWK_MESHTASTIC_WORKER`;
  2. the pinned venv (under `SQUAWK_MESHTASTIC_HOME`);
  3. the system `python3`.

  With system `python3`, only the simulator is available.
- **Home directory.** Each session gets a private home directory, which is removed when the worker stops. The Meshtastic library's own files therefore never land in the user's home.

### Protocol (mesh-protocol v1)

One JSON object per line.

| Direction | Shape |
|---|---|
| Request | `{"v":1,"id":N,"method":"…","params":{…}}` |
| Response | `{"v":1,"id":N,"ok":true,"result":…}` or `{"v":1,"id":N,"ok":false,"error":{"code","message"}}` |
| Event | `{"v":1,"event":"connection"\|"text"\|"ack"\|"node","data":{…}}` |

Methods: `hello`, `discover`, `connect`, `disconnect`, `refresh`, `send_text`, `add_group`, `invite`, `parse_invite`, `join_invite`, `shutdown`.

The core treats the worker as untrusted:

- **Lines.** Lines are capped at 64 KiB, and every event is parsed into a typed struct that rejects unknown fields.
- **Requests.** Request ids must match, and every call has a timeout: 15 s for hello and discover, 90 s to connect over serial, 20–30 s for sends and writes.
- **Failures.** A protocol violation, an unexpected exit or a timeout ends the session. Any message still "Sending" then becomes "No confirmation" (unconfirmed).

### Data (SQLite, migration 0007)

| Table | Holds |
|---|---|
| `mesh_devices` | The user's own nodes: number, names, hardware, firmware, last transport |
| `mesh_nodes` | Nodes each device has heard: names, last heard, hops, SNR, whether it has a public key, the user's local alias. No positions. |
| `mesh_channels` | Each device's eight slots: role, name and privacy (`public` / `private` / `unencrypted`). **No keys.** |
| `mesh_conversations` | One per direct peer, and one per group (slot + name), with the draft and the unread count |
| `mesh_messages` | Text, direction, packet id, delivery status, failure detail, proof (`pki`), hops, SNR, attempts |

Incoming duplicates are dropped by a unique index on (device, sender, packet id).

## What transmits, and who decides

| Action | Transmits? | Triggered by |
|---|---|---|
| Send (`mesh_send`) | Yes, through the node | The user's Send button or Enter |
| Retry, or Send on a saved message (`mesh_resend`) | Yes | The user's Retry or Send |
| Save for later (`mesh_queue`) | No | Send while disconnected |
| Draft (`mesh_draft`) | No | Typing (saved locally after 600 ms) |
| Add a group (`mesh_group_add`) | Writes the node's channel config | The user's approval in the group wizard |
| Join from an invite (`mesh_invite_join`) | Writes the node's channel config | The user's approval in the join dialog |

These four commands are pinned in the `MESSAGING` table in `src-tauri/src/lib.rs`, and a test keeps that table in step with the command list.

**Burst limit.** The core refuses more than 5 user sends in 30 seconds. This stops a stuck key or a runaway script from flooding a shared channel.

**No automatic resend.** Squawk never retries a send on its own, and never sends queued messages when the node reconnects. The sidebar shows "N messages saved while disconnected, not sent yet" and the user sends each one.

### Group changes

1. The wizard asks for a name (at most 11 bytes) and privacy, and picks the first empty secondary slot (1–7).
2. The review step lists the exact change: the device, the slot, the name, the key type, and the unchanged radio-wide settings. The user ticks "I understand anyone with the invite can read and post" and presses **Add group to …**.
3. The worker checks the slot is still empty, generates a 32-byte key for a private group, and writes only that channel. It never calls the library's `setURL`, because that also overwrites the LoRa config.
4. The invite step shows a link and a QR code. Both carry the key, so they are only shown there and never stored or logged.

**Joining.** The worker parses the link and keeps the key behind a one-time token. The dialog shows the group names and privacy, and compares the link's LoRa settings with the node's. If the region, preset or frequency slot differ, Join is disabled and Squawk explains the mismatch. It never changes radio-wide settings.

## Delivery states

| UI label | Stored status | When |
|---|---|---|
| Not sent · saved for later | `queued` | Written while disconnected |
| Sending… | `sending` | Handed to the node |
| Delivered to the mesh | `mesh` | A broadcast that was heard relayed |
| Relayed · not confirmed yet | `relayed` | A direct message relayed by a neighbour (implicit ack) |
| Delivered | `delivered` | The recipient's routing ack |
| Delivered · confirmed by their key | `delivered` + `pki` | The ack was PKI-encrypted by the recipient |
| Failed · reason | `failed` | A routing error (no route, max retransmit, duty cycle …) |
| No confirmation · the node disconnected | `unconfirmed` | The session ended while it was still sending |

**Order.** States only move forward (`advance()` in `store/mesh.rs`).

**What counts as delivery.** An ack from a node that is not the recipient does not count as delivered. An error that arrives after delivery is ignored.

**Retry.** Failed, unconfirmed and queued messages show Retry, or Send now.

**Not shown, by design.** There are no read receipts, no typing indicators and no online status.

## The assistant

The floating assistant can help with Messages, but it cannot send, change groups, or touch radio settings.

| Ability | How | Effect |
|---|---|---|
| Explain groups, privacy, delivery | `explain_setting` topics `mesh-groups`, `mesh-privacy`, `mesh-delivery` (local glossary) | Text only |
| Find contacts | `find_contacts` | Names, ids, minutes since last heard, hops, whether DMs are encrypted. No positions, no keys. |
| See conversations | `list_conversations` | Titles, kinds, privacy, unread counts, group names. **No message text.** |
| Explain a failure | The context note for the open conversation | The conversation's title and the latest sent message's delivery state and reason. No message text. |
| Draft a message | `suggest_draft` | A button. Pressing it opens the conversation with the text in the composer; the user reads it and presses Send. |
| Prepare a group | `suggest_group` | A button. Pressing it opens the group wizard filled in; the user reviews and approves the change there. |

**Checks on suggestions.** Both are checked in the core:

- **Draft.** The recipient must be an existing conversation or a heard node; the model cannot invent one. The text must fit one packet (200 bytes).
- **Group.** The name must be 11 bytes or fewer, privacy must be private or public, and the name must not already be on the node.

**Not a plan.** A suggestion is not a plan and changes nothing. The Messages page handles a button press by calling `mesh_draft` or opening the wizard, never `send`, `queue`, `addGroup` or `joinInvite`. A test checks this (`tests/agent-ui.test.ts`).

**Untrusted names.** Node names come from the air, so they are untrusted. They reach the model only as quoted data, trimmed to 40 characters, and the model's output is still limited to the typed tool allowlist.

## UI map

| Area | File |
|---|---|
| Page, sidebar, thread, bubbles, composer, details, connect panel, new message | `src/messages/MessagesPage.tsx` |
| Group wizard, invite (QR + link), join dialog, privacy badge | `src/messages/GroupDialogs.tsx` |
| QR code (qrcode-generator 2.0.4, MIT) | `src/messages/QrCode.tsx` |
| Styles (classes prefixed `msg-` where they would clash) | `src/ui/messages.css` |
| Client and presentation helpers | `src/services/mesh.ts` |

## Tests

| Suite | What it covers |
|---|---|
| `adapters/meshtastic/test_meshtastic_worker.py` (12) | Codec against the official protobufs, invite round trip, packet translation, simulator scenarios, protocol errors. Two tests need the pinned library; they skip on plain system Python. |
| `src-tauri/src/store/mesh.rs` tests (3) | Forward-only delivery states, dedupe, drafts and the queue, a disconnect marking "sending" as unconfirmed |
| `src-tauri/src/mesh/tests.rs` (5) | End to end against the simulated mesh, with a real worker process. Covers: connect; privacy per slot; duplicate incoming dropped; delivered with PKI proof; MAX_RETRANSMIT failure; Retry counts attempts; byte and control-character limits; no message text in the audit log; saved messages stay unsent after a restart and a reconnect; groups only into empty slots on the approved node; the invite round trip; join refused for a name already in use; no key in the audit log; the burst limit; LoRa differences explained |
| `src-tauri/src/agent/tools.rs` (3) and `gateway_tests.rs` (1) | Assistant lookups leave out message text and keys; drafts resolve real recipients and respect the byte limit; group suggestions are validated; nothing is sent or planned |
| `tests/mesh-ui.test.ts`, `tests/agent-ui.test.ts` | Status wording, "heard" wording, byte counting; every suggestion kind is rendered; the suggestion handler never sends or writes |

Run the worker tests with the pinned library:

```
~/.cache/squawk/meshtastic/2.7.11/venv/bin/python -m unittest discover -s adapters/meshtastic -p 'test_*.py'
```

## Hardware acceptance

**BLOCKED: no Meshtastic node available.** Until each line below passes on real hardware, with evidence in `docs/evidence/messages/hardware/`, Squawk claims no hardware support. The serial path (`SerialSession`) has only been exercised through the library's API, not with a device.

| # | Test | Pass condition | Status |
|---|---|---|---|
| H1 | Discover | The node's USB serial port is listed and marked likely | BLOCKED |
| H2 | Connect | Identity, firmware, channels (privacy only), LoRa summary and node list appear; no key in the UI, logs or database | BLOCKED |
| H3 | Direct message to a second node running the official app | Arrives; the status reaches Delivered, and "confirmed by their key" when both nodes have PKI | BLOCKED |
| H4 | Message from the official app | Appears once, in the right conversation, with hops and SNR | BLOCKED |
| H5 | Out of range or switched-off recipient | Ends Failed with the routing reason, not Delivered | BLOCKED |
| H6 | Broadcast on the primary channel | Delivered to the mesh after a relay; the official app shows it | BLOCKED |
| H7 | Unplug mid-send | "No confirmation"; the session ends cleanly; Reconnect works | BLOCKED |
| H8 | Create a private group, then join it on the second node from the QR code in the official app | The second node can read and post in the group; the first node's LoRa config is unchanged (compare before and after exports) | BLOCKED |
| H9 | Join an invite made by the official app | Joined into an empty slot; the radio-wide settings are unchanged | BLOCKED |
| H10 | Invite with a different region or preset | Join disabled with an explanation; nothing written | BLOCKED |
| H11 | Firmware matrix | Record the firmware versions tested; untested versions are listed as such | BLOCKED |

Before H8 and H9, export the node's config with the official app, as a backup and for the before/after comparison.

## Not built yet

- TCP (Wi-Fi) and Bluetooth transports. They fit the `Session` interface in the worker, but there is no UI or test for them.
- Removing or renaming a group from Squawk. Use the official app for now.
- Positions, telemetry, waypoints, MQTT, store-and-forward and canned messages.
- Multiple nodes connected at once. One session at a time; history from earlier nodes stays readable.
