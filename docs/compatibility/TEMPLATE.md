# Compatibility report: <Vendor> <Model> · firmware <x> · <OS>

Status per operation is `squawk-verified` only when this report's evidence passed review. Anything not tested stays `upstream-reference`. Procedure: `docs/design/PHYSICAL-TEST-PROTOCOL.md`.

| Field | Value |
|---|---|
| Date / operator / reviewer | |
| Squawk commit / CHIRP pin / adapter version | |
| Radio vendor / model / CHIRP model id | |
| Hardware revision / serial (last 4 only) | |
| Firmware (radio display / read identity) | |
| Cable chipset / USB VID:PID / genuine or clone | |
| OS / architecture / driver | |

| Operation | Result | Evidence |
|---|---|---|
| Read (3 consecutive SHA-256) | | |
| Upstream CHIRP opens the exported .img identically | | |
| Read faults (unplug, power off, busy port, wrong model) | | |
| Preview diff limited to edited memories | | |
| Approved write | | |
| Readback semantic equivalence | | |
| Receive-only memory cannot transmit (dummy load) | | |
| Recovery drill (restore original; SHA-256 matches) | | |
| Write fault behaviour | | |

## Notes, volatile bytes, anomalies

## Support status assigned
