# Protocol simulator worker (test double — no hardware)

`sim_worker.py` speaks adapter protocol v1 (`schemas/adapter-protocol-v1.schema.json`) for a **fictional** radio, `SIM-UV1`. It exists so the Rust supervisor can be tested against a real child process. It opens no ports, makes no network requests and has no write, upload, firmware or transmit method. A test (`adapters/test_sim_worker.py`) statically checks that it imports no serial, USB, socket, HTTP, ctypes or subprocess modules.

Nothing produced by the simulator is evidence of support for any real radio.

## Fault modes (`--fault`)

| Mode | Behaviour | Expected supervisor outcome |
|---|---|---|
| `none` | Normal hello/probe/capabilities/discover/read/decode | success |
| `bad-version` | `hello` reports contract version 99 | `UNSUPPORTED_CONTRACT` |
| `garbage` | `probe` writes a non-JSON line | `PROTOCOL_ERROR` |
| `oversized` | `probe` writes a ~2 MB line | `MESSAGE_TOO_LARGE` |
| `wrong-id` | `probe` answers with a different request id | `PROTOCOL_ERROR` |
| `extra-field` | `probe` response has an unknown top-level field | `PROTOCOL_ERROR` |
| `claims-write` | `capabilities` claims `write: experimental` | `POLICY_VIOLATION` |
| `wrong-model` | read returns a `SIM-UV2` identity | `WRONG_MODEL` |
| `partial` | read returns 3000 of 4096 bytes (hash consistent) | `PARTIAL_READ` |
| `corrupt-hash` | read's `sha256` does not match bytes | `CHECKSUM_MISMATCH` |
| `disconnect` | read reports `DISCONNECTED` at 50 % | `DISCONNECTED` |
| `crash` | process exits with status 3 at 50 % | `WORKER_EXITED` |
| `hang` | read never answers and ignores cancel | `TIMEOUT` (worker killed) |
| `slow` | 200 ms per chunk, honours cancel | `CANCELLED` |
| `invalid-dmr` | decode emits DMR IDs 0 and 16777216 | `INVALID_PROFILE` |
| `stderr-flood` | writes ~2 MB to stderr before answering | success (no deadlock) |
| `spoof-code` | worker sends supervisor-only code `TIMEOUT` | `PROTOCOL_ERROR` |

## SIM-UV1 image layout (4096 bytes)

| Offset | Size | Content |
|---|---|---|
| 0 | 8 | magic `SQKSIM01` |
| 8 | 16 | model, ASCII, NUL padded |
| 24 | 16 | firmware, ASCII, NUL padded |
| 40 | 64 × 32 | memory slots: `>BIIBBBH16sH` = flags (used, rx-only, dmr), rx/10 Hz, tx/10 Hz (0 = none), mode, colour code, slot, contact index, name, tone (0.1 Hz) |
| 2088 | 16 × 24 | contacts: used, DMR ID (24-bit BE), kind, name |
| 2472 | 1624 | opaque "vendor settings" the portable profile cannot represent (reported by `decode` as `opaque`) |

`python3 adapters/sim/sim_worker.py --dump-image out.img` writes the deterministic fixture image (SHA-256 `af286929ee17c8cea387070c3d61f71375cd0690a7d60eb35c629880576afc9b`).
