# Compatibility data

| File | What it is |
|---|---|
| `CHIRP-COVERAGE.md` | Human-readable status of every CHIRP driver in Squawk (generated) |
| `chirp-coverage-86e9d31.json` | Same, machine-readable (generated) |
| `chirp-inventory-86e9d31.json` | Every driver in the pinned CHIRP tree: clone/live/file, sub-devices, test image, sibling image (generated) |
| `chirp-sweep-images-86e9d31.json` | Raw per-model results of the image sweep (Rust `chirp_coverage_sweep_all_upstream_images`) |
| `chirp-sweep-live-86e9d31.json` | Raw per-model results of the live-driver sweep (Python `LiveDriversOfflineSweep`) |
| `TEMPLATE.md` | Physical compatibility report template (hardware evidence; none recorded yet) |

**Offline coverage is not hardware verification.** A model becomes `squawk-verified` only with a filled-in physical report (`docs/design/PHYSICAL-TEST-PROTOCOL.md`).

Regenerate after changing the CHIRP pin or the worker (needs `scripts/chirp-dev-setup.sh`):

```bash
H=~/.cache/squawk/chirp/86e9d31cd34f2caaf2a63e064810e2a9e52b1645
$H/venv/bin/python -I -B adapters/chirp/tools/inventory.py --chirp-src $H/src --out docs/compatibility/chirp-inventory-86e9d31.json
SQUAWK_COVERAGE_OUT=docs/compatibility/chirp-sweep-images-86e9d31.json \
  cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored chirp_coverage_sweep      # ~5 min
(cd adapters/chirp && SQUAWK_LIVE_OUT=../../docs/compatibility/chirp-sweep-live-86e9d31.json \
  python3 -m unittest test_chirp_worker.LiveDriversOfflineSweep)
python3 -I adapters/chirp/tools/coverage_report.py --inventory docs/compatibility/chirp-inventory-86e9d31.json \
  --sweep docs/compatibility/chirp-sweep-images-86e9d31.json --live docs/compatibility/chirp-sweep-live-86e9d31.json \
  --out-json docs/compatibility/chirp-coverage-86e9d31.json --out-md docs/compatibility/CHIRP-COVERAGE.md
```

The image sweep fails if any model fails for a Squawk-attributable reason. Correct blocking (for example a radio that cannot store receive-only memories) is not a failure.
