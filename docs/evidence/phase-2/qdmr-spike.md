# Phase 2 spike: QDMR / dmrconf execution (offline, no radio)

- **Date:** 2026-11-20 · macOS 26.5.2 arm64 · approved by the project owner: `brew install qdmr`
- **Installed:** qdmr 0.15.1 (Homebrew bottle). The install poured **73** formulae (the Qt 6 stack), not the 56 estimated in Phase 0. `python3` was not repointed (still 3.14.8).
- **Binary:** `/opt/homebrew/bin/dmrconf`, `dmrconf --version` → `dmrconf 0.15.1`. Signature: **ad-hoc** (`Signature=adhoc`, no Team ID): fine for development, not distributable as-is.
- **Radio keys (`dmrconf --list-radios`):** 26 keys:
  opengd77, openuv380, openrtx, rd5r, gd73, gd77, md390, rt8, uv390, md-uv380, rt3s, md2017, rt82, d868uve, d868uv, dmr6x2uv, dmr6x2uv2, d878uv, d878uv2, d578uv, d578uv2, d168uv, rt84, dm1701, dr1801uv, dm32uv.
- **Commands (from `--help`):** detect, verify, read, write, write-db, encode, encode-db, decode, info. Risky options confirmed: `--init-codeplug`, `--update-device-clock`, `--auto-enable-gps`, `--auto-enable-roaming`, `--ignore-limits`, `--radio` override warning for writes.
- **Isolation:** run with `env -i PATH=… HOME=<scratch>`. `dmrconf` wrote nothing into HOME.

## Offline round trip: upstream `examples/minimal.yaml` (v0.15.1, fetched to scratch, not vendored; SHA-256 prefix dccaa46928eeca32)

Command per radio: `encode --radio=K minimal.yaml 1.dfu` → `decode --radio=K 1.dfu 1.yaml` → `encode --radio=K 1.yaml 2.dfu`, all with 60 s timeouts.

| Key | encode / decode / re-encode | Binary size | 1.dfu vs 2.dfu |
|---|---|---|---|
| d878uv | 0 / 0 / 0 | 15749 | **9 bytes differ** |
| uv390 | 0 / 0 / 0 | 844093 | **9 bytes differ** |
| gd77 | 0 / 0 / 0 | 124861 | identical |
| opengd77 | 0 / 0 / 0 | 126271 | identical |
| dm1701 | 0 / 0 / 0 | 844093 | **10 bytes differ** |
| dm32uv | 0 / 0 / 0 | 49549 | **9 bytes differ** |

The differences are **not timestamps**. Decoding the two binaries gives different YAML: QDMR's decode → encode changes real settings.

```text
d878uv  yaml1 → yaml2:  backlightDurationRX: infinite → 239 s ;  new 'tot: 2010 s' (radio-wide TX timeout)
uv390   yaml1 → yaml2:  micGain: 2 → 1 ;  channel timeout: !default "" → 105 s (4 channels)
```

Third cycle: d878uv is then stable (0 bytes); uv390 still changes 5 bytes.

## Consequences for Squawk (ADR-003)

- `dmrconf` CLI execution is now **proven** for offline encode/decode on 6 radio families. The supervised-subprocess integration mode is viable.
- **A QDMR re-encode must never be assumed lossless.** Every DMR write plan must compare the base and candidate decodes for *all* settings and entities, and block on any change the user did not make. This is the same independent-verification rule as Phase 1.
- PyYAML 6.0.3 has a cp314 arm64 wheel (`sha256:34d5fcd24b8445fadc33f9cf348c1047101756fd760b4dacb5c3e99755703310`) for parsing `dmrconf` YAML inside a supervised worker.
