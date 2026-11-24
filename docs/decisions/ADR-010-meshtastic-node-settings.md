# ADR-010: A full Meshtastic section, including node settings

Status: accepted by the project owner, 2026-11-23. Amends ADR-009.

## Context

ADR-009 made Squawk Messages a messaging workspace, and kept one hard rule: Squawk never changes a node's radio-wide settings (region, modem preset, frequency slot). It only filled empty secondary channel slots.

On the first hardware test, the owner's node (a LilyGO T-Echo) had a private main channel. Its frequency therefore followed that channel's name, and it could not hear the public LongFast mesh. The owner then asked for Meshtastic to be "a fully functioning section of Squawk, just like the Meshtastic app", with all of it full featured. They chose:
- to change node settings from Squawk (starting with joining the public mesh);
- an opt-in online map.

## Decision

### Node settings can change, through one safe path

Squawk may change any node setting the official apps can, including channels, LoRa and the other config and module sections, as they are added. Every change takes the same path:

1. **Plan.** The worker turns a closed, typed request into the exact change. The plan lists every channel slot and setting that changes (before and after), the frequency before and after (the firmware's formula, where the region's band is known), notes and blockers. It also carries a digest of the node's current state plus the change.
2. **Approval.** The user reviews that plan and approves it. The core passes the plan's digest back. If the node changed in the meantime, the worker refuses (`STALE`) and writes nothing.
3. **Backup first.** The worker writes a backup file to `<app data>/backups/meshtastic/`, with mode 0600, and reads it back.
   - It holds every channel slot with its key, the LoRa settings, the other sections without identity keys or passwords, and a link the official app can restore.
   - The core and UI only ever see the file's name and hash.
4. **One transaction.** The write is a single settings transaction (begin, writes, commit), so the node saves it all at once. Channels that keep a key are written before the slot they leave, so a key is never in one place only.
5. **Restart and read back.** The worker waits for the node to restart and come back. It reopens the connection, which only reads, and compares every written value. Any difference is reported, with the backup offered for restore. Nothing is retried.
6. **Restore.** Restoring a backup goes through the same path, and makes a fresh backup first.

Requests name their keys symbolically: the public default key, a copy of a slot's key, or the key from a backup. Keys therefore still never pass through the core, the UI, logs, the database, the audit log or the assistant.

### What does not change

Firmware flashing stays out of Squawk (AGENTS.md: no firmware updater in v1). Transmissions are still only the user's Send and Retry.

The assistant still cannot change settings. At most it can open a filled-in form for the user to review.

### Positions and the map (owner's choice: online map, opt-in)

Node positions may be stored in the local database, for the node list and the map. Map tiles come from OpenStreetMap only after the user switches the map on; the tile server then sees which area is viewed. Until then, nothing is fetched. This is the second network use after ADR-007's repeater directory, and it is allowlisted the same way.

### Roadmap

1. Node settings foundation, and **Join the public mesh (LongFast)**. Done: `src-tauri/src/mesh/settings.rs`, `src/messages/NodeSettings.tsx`.
2. Nodes: details, signal, battery, channel use, traceroute, favourite and ignore.
3. Every config and module setting through the same path.
4. The map (opt-in tiles) and positions.
5. Reactions and replies.
6. Bluetooth and TCP/Wi-Fi transports.

## Consequences

- ADR-009's "the radio-wide LoRa config is never changed" now reads: "is changed only through the ADR-010 path".
- The `MESSAGING` command table has two more `configure` commands: `mesh_config_apply` and `mesh_restore_apply`. A test pins the list.
- Hardware claims still need hardware evidence. The settings path has been run against the simulator and the library's real message types. The first real run is the owner's T-Echo, joining LongFast.
