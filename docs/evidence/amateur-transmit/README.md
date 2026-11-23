# Amateur channels transmit too (ADR-008): evidence

Rendered on 2026-11-23 with `docs/evidence/ui-polish/ui-shots.mjs` (IPC mocked). The repeaters are synthetic: made-up callsigns, with the usual offsets as their listed inputs.

| File | Shows |
|---|---|
| `native-tx-add-repeater.png` | Add channel › a 2 m repeater: receive 146.940, transmit 146.340 (−600 kHz, the list's input) with its 100 Hz access tone. The notice says to check the list before transmitting. |
| `native-tx-bulk-simplex.png` | **Transmit on receive** on three selected channels. The two amateur calling channels become simplex; Weather RX (162.550) stays receive-only. |
| `native-settings-channels.png` | Settings › Channels › **Transmit on amateur channels** (on), with the responsibility note. |

The harness logged `native-tx-bulk-simplex`:

```
["National Call (RX) | 146.520 00simplex", "UHF Calling (RX) | 446.000 00simplex", "Weather RX | RX only", "DMR Example (RX) | RX only"]
```

## Checks

- `npx vitest run`: 211 passed. New tests:
  - `bands`: amateur band edges, the simplex default, and that simplex follows the receive frequency;
  - transmit from a repeater's listed input and tone (none for non-amateur repeaters or records without an input);
  - essentials with transmit.
