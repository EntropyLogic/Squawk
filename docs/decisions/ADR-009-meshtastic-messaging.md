# ADR-009: Squawk Messages (Meshtastic)

Status: accepted, 2026-11-23; amended by [ADR-010](ADR-010-meshtastic-node-settings.md) (node settings may change, through a backed-up, approved, verified path).

## Context

The project owner asked for a messaging workspace for Meshtastic nodes that works like a familiar messaging app, while keeping the real protocol's behaviour, security and delivery semantics. Until now Squawk never transmitted. Sending a Meshtastic message does transmit: the connected node puts the packet on the air.

## Decision

### Integration

- **The official client.** Squawk uses the official Meshtastic Python client (GPL-3.0-only, the same licence as Squawk).
  - It runs in an isolated, supervised worker, `adapters/meshtastic/meshtastic_worker.py`.
  - It is installed per user at a pinned version by `scripts/meshtastic-dev-setup.sh`, from `adapters/meshtastic/requirements.lock`, which records the dependency licences.
  - It is never vendored.
- **Worker protocol.** The worker speaks JSON lines (mesh-protocol v1): requests and responses, plus pushed events (connection, text, ack, node).
- **The core treats the worker as untrusted.** Lines are bounded, request ids must match, names are cleaned, and any protocol violation kills the worker.
- **Transports.** Serial/USB comes first, through the official `SerialInterface`. A deterministic **simulated mesh** (standard library only) backs the tests and demos, and is always labelled as simulated. TCP and Bluetooth fit the same session interface but are not built yet.

### Transmitting

Messaging transmits, under these rules:

- **Only the user sends.** A message is transmitted only when the user presses Send (or Retry on a failed message).
- **No automatic resends.** Squawk never retries on its own. The node's own retransmissions are part of the protocol, not Squawk retries.
- **Drafts and queued messages need the user.** Drafts, and messages written while disconnected, are kept locally and marked as not sent. They go out only when the user sends them.
- **The assistant never transmits.** It may draft text, which the user then sends. It also never changes channel keys or radio settings.
- **Squawk itself does not transmit.** "Squawk never transmits" now reads: the Signal lab only receives, and Squawk transmits nothing by itself. Messages go out through your Meshtastic node when you send them.

### Groups and keys

- **Groups are channels.** A group is a Meshtastic channel. The primary channel (slot 0) and secondary channels (slots 1–7) keep their meaning, and all of them share the radio-wide LoRa settings: region, modem preset and frequency slot.
- **Privacy comes from the key.** It is shown as:
  - **public:** the well-known default key, which anyone with Meshtastic can read;
  - **private:** a custom key;
  - **unencrypted:** no key.

  Default public channels are always labelled not private. Squawk does not promise membership control: anyone with a group's key can read it and post to it, and a key cannot be taken back from someone who has it.
- **Keys stay out of sight.** Channel keys never appear in responses, events, logs, the database, the audit log or assistant prompts. The only exception is an invite link, which carries the key by design: it is shown only in the invite dialog and is never stored. A parsed invite's key stays inside the worker, behind a token.
- **Writing to the node.** Writes only fill an empty (DISABLED) secondary slot. The worker checks the slot is still empty, and the write happens only after the user approved the exact change (the device, the slot, the name, the privacy). Keys for private groups are generated in the worker (32 random bytes).
- **The radio-wide LoRa config is never changed.** The client's own `setURL`, even in "add only" mode, also overwrites the LoRa config, so Squawk does not use it. A joining radio must match the group's region, preset and frequency slot. If it doesn't, Squawk explains the difference and changes nothing.

### Delivery states

Delivery states follow what the protocol reports:

| State | Meaning |
|---|---|
| Queued locally | Not sent (written while disconnected) |
| Sending | Handed to the node |
| Delivered to the mesh | A broadcast that a neighbour was heard relaying (implicit acknowledgement) |
| Relayed, not confirmed | A direct message that was relayed, but the recipient has not acknowledged it |
| Delivered | The recipient's node acknowledged it |
| Delivered, confirmed by key | The acknowledgement was PKI-encrypted by the recipient's key |
| Failed | With the routing reason: no route, maximum retransmissions, duty-cycle limit and so on |

There are no read receipts and no online presence; Squawk shows "last heard" instead. Messages are limited to 200 UTF-8 bytes.

### Local first

- **Storage.** Messages, drafts, nodes and aliases are stored in the local SQLite database. Incoming duplicates are removed by sender and packet id.
- **No cloud.** No cloud account is needed and there is no cloud dependency. MQTT is not used.

## Consequences

- AGENTS.md's rule ("no RF transmission from AI or background routines") still holds. User-initiated sends are the only transmissions.
- The settings and status wording that said "never transmits" changes as described above.
- Hardware claims wait for a physical interoperability test against supported firmware and the official app (docs/design/MESSAGES.md, "Hardware acceptance").
