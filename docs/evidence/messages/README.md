# Squawk Messages: evidence

Rendered on 2026-11-23 with `docs/evidence/ui-polish/ui-shots.mjs`, at 1440×900, with IPC mocked.

- **The mesh is made up.** Every node, name, conversation and invite in these images is synthetic. The node shows "Simulated" wherever it appears.
- **Nothing came from a real radio.** No physical Meshtastic node was connected, and nothing was transmitted.
- **Assistant reply.** The assistant's reply in the two assistant shots is a scripted mock turn, not model output.
- **Blurring.** The harness blurs text marked private (`data-private`) in the assistant panel. That is why the draft preview and the recipient's name are blurred in `native-messages-assistant.png`.

Design and protocol: [`docs/design/MESSAGES.md`](../../design/MESSAGES.md). Decision: [ADR-009](../../decisions/ADR-009-meshtastic-messaging.md).

| File | Shows |
| --- | --- |
| `native-messages-connect.png` | First run, before any node has been connected. Serial ports are listed, and the simulated mesh is offered for trying it out. |
| `native-messages-thread.png` (`-dark`) | A direct conversation showing three delivery states: **Delivered · confirmed by their key**, **Relayed · not confirmed yet**, and **Failed** with its reason and Retry. Ana's node shows as "heard 2 min ago" on a direct link, with a details column. |
| `native-messages-sending.png` | Just after pressing Enter: the new message shows "Sending…". |
| `native-messages-sent.png` | The same message about a second later: "Delivered · confirmed by their key". The composer is empty and back to one line. |
| `native-messages-group.png` (`-dark`) | The private group "Trailhead": its privacy badge and its slot. |
| `native-messages-new-group.png` | The group wizard's review step for "Ridge crew" (private). It shows the exact change, says the radio-wide settings stay unchanged, and requires the "I understand" checkbox. |
| `native-messages-invite.png` (`-dark`) | After approval: the invite as a QR code and a link, with the warning that it carries the key. |
| `native-messages-join-mismatch.png` | An invite for a group on different radio-wide settings. The differences are listed, and Join is disabled. |
| `native-messages-offline.png` | Disconnected. The history is readable, Send becomes "Save for later", and a saved message is marked as not sent. |
| `native-messages-assistant.png` | Asking the assistant why a message to Cleo was not confirmed. It answers from the open conversation's delivery state and the local glossary, then offers **Open draft to …**, a button. Nothing has been sent. |
| `native-messages-drafted.png` | After pressing that button (from another conversation): Cleo's conversation opens with the drafted text in the message box, and a notice says to read it and press Send. The previous draft ("Heading down at 4") was replaced. |

## Checks (2026-11-23)

| Suite | Result |
| --- | --- |
| `cargo test --no-default-features --lib` | 176 passed, 36 ignored (hardware and model evals) |
| `cargo clippy --no-default-features --all-targets -- -D warnings` | clean |
| `npx vitest run` | 216 passed |
| `npm run check`, `npm run build` | pass |
| Worker tests, pinned venv (`meshtastic` 2.7.11) | 12 passed |
| Worker tests, system `python3` | 10 passed, 2 skipped (the two that need the library) |

## Hardware

**BLOCKED.** No physical node has been tested. The acceptance list is in `docs/design/MESSAGES.md`, under "Hardware acceptance".
