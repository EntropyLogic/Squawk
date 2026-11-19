# Phase 0 spike evidence — CHIRP / `chirpc` (read-only, offline)

- **Date:** 2026-11-19 (UTC 18:26–19:00)
- **Host:** macOS 26.5.2 (build 25F84), arm64, Python 3.14.8 (Homebrew)
- **Hardware attached:** none. Nothing in this file is evidence of radio support.
- **Decision record:** [ADR-002](../../../decisions/ADR-002-chirp-integration.md)

All third-party files stayed in the session scratchpad (`…/scratchpad/spikes/chirp/`). Nothing from CHIRP was copied into this repository.

## 1. Obtaining CHIRP

### 1a. Official CHIRP-next wheel archive: blocked for automated clients

```text
$ curl -sS -L --max-time 20 -o /dev/null -w "%{http_code} %{url_effective}\n" https://archive.chirpmyradio.com/chirp_next/
403 https://archive.chirpmyradio.com/chirp_next/
```

The body was a Cloudflare "Just a moment…" JavaScript challenge. Automated or CI download of the official wheel is therefore not possible without a browser. A Squawk installer **cannot** fetch CHIRP builds from this archive unattended.

### 1b. PyPI name collision (supply-chain hazard)

```text
$ curl -s https://pypi.org/pypi/chirp/json | python3 -c '…print name, version, home_page…'
chirp 1.2.2 http://melizalab.github.io/chirp {'Download': 'https://github.com/melizalab/chirp/releases', ...}
```

The PyPI package named `chirp` is an **unrelated project** (melizalab). `pip install chirp` would install the wrong software. `importlib.util.find_spec("chirp")` is not proof that CHIRP is installed. The probe now checks the on-disk layout (`chirp_common.py` + `drivers/`) instead; see `adapters/chirp/probe.py` and `adapters/test_probes.py::ChirpProbeTests`.

### 1c. Upstream source at a pinned commit (used for this spike)

```text
$ gh api repos/kk7ds/chirp --jq '{default_branch, license: .license.spdx_id, pushed_at}'
{"default_branch":"master","license":"GPL-3.0","pushed_at":"2026-11-18T23:28:36Z"}
$ gh api repos/kk7ds/chirp/commits/master --jq '{sha, date: .commit.committer.date}'
{"date":"2026-11-18T23:28:36Z", "sha":"86e9d31cd34f2caaf2a63e064810e2a9e52b1645"}
$ curl -sSL -o chirp-86e9d31….tar.gz https://codeload.github.com/kk7ds/chirp/tar.gz/86e9d31cd34f2caaf2a63e064810e2a9e52b1645
$ shasum -a 256 chirp-86e9d31cd34f2caaf2a63e064810e2a9e52b1645.tar.gz
6febc381d65823762fc6d493b75b4d869815ebda38e70d5ece14229d85ba20be
```

CHIRP has no GitHub releases. Its tags (`release_0_4_0` …) are legacy. Builds are date-stamped "next" builds published only on the Cloudflare-protected archive.

### 1d. Install into an isolated venv, without wxPython

```text
$ python3 -m venv venv
$ ./venv/bin/python -m pip install ./src/chirp-86e9d31cd34f2caaf2a63e064810e2a9e52b1645
Successfully installed certifi-2026.10.23 charset_normalizer-3.5.2 chirp-0.0.0 idna-3.20 lark-1.3.1 pyserial-3.5 requests-2.34.2 suds-1.2.0 urllib3-2.8.0 yattag-1.16.1
```

Runtime dependencies from `pyproject.toml` are `pyserial, requests, yattag, suds, lark` (`pywin32` on Windows only). wxPython is an optional `[wx]` extra needed only by the GUI. **`chirpc` and the driver API work without wxPython.** The package version is `0.0.0` and `CHIRP_VERSION = "py3dev"` for source installs, so build identity must come from the pinned commit SHA.

## 2. Licence observations at 86e9d31

- `COPYING`: GNU GPL version 3.
- Per-file headers (`grep` over `chirp/**/*.py`): 263 files, of which 247 carry a GPL header. Of those, 158 say "either version 3 of the License, or (at your option) any later version" and 89 say "either version 2 … or any later version", e.g. `chirp/drivers/uv5r.py`, `chirp/settings.py`, `chirp/drivers/h777.py`. GPL-2.0-or-later and GPL-3.0-or-later code can both be used under GPL-3.0, which is compatible with Squawk's GPL-3.0-only licence.
- 16 files have **no licence header**. These include the vendored `chirp/pyPEG.py` ("YPL parser 1.5, written by VB."), `chirp/drivers/fake.py`, `thd74.py`, `icomciv.py`, `ts790e.py` and `chirp/sources/*`. Their provenance must be confirmed before CHIRP is redistributed inside a Squawk bundle.
- Network-capable modules exist (`import requests` in `chirp/sources/{repeaterbook,dmrmarc,amsats,przemienniki_*,mapy73pl}.py`, `chirp/wxui/{bugreport,report,developer}.py`). The driver path (`chirp.directory`, `chirp.drivers.*`) does not import them. A Squawk worker must never import `chirp.sources` or `chirp.wxui`.

## 3. `chirpc` behaviour (commands and verbatim output)

### 3a. Hidden output redirection into the user's home directory

The first `chirpc --help` and `--version` runs from a non-TTY shell printed **nothing**:

```text
$ chirpc --version            # exit=1, no output
$ chirpc --help > help.txt    # exit=0, help.txt is 0 lines
```

Cause (`chirp/logger.py` lines 85–97): if `CHIRP_TESTENV` is unset and stdin is not a TTY (or `sys.frozen`, or `CHIRP_DEBUG_LOG` is set), CHIRP opens `<config dir>/debug.log` in **write (truncate) mode** and assigns `sys.stdout = sys.stderr = log`. On macOS and Linux the config dir is `$HOME/.chirp` (`chirp/platform.py`).

Side effect observed: these runs created `~/.chirp/debug.log` in the real user home. CHIRP had never been installed on this machine, so the spike created the directory. Its contents (the help text) were saved to the scratchpad and the directory was removed (`rm ~/.chirp/debug.log && rmdir ~/.chirp`). Every later command ran with `HOME=<scratch>/work/home CHIRP_TESTENV=1 … </dev/null`.

Even with `CHIRP_TESTENV=1`, importing CHIRP still creates `$HOME/.chirp` (`UnixPlatform.__init__` → `mkdir`); this was observed in the isolated HOME. **A supervised worker must pin `HOME` (or the CHIRP config path) to a Squawk-owned directory and set `CHIRP_TESTENV=1`, or its stdout protocol will be silently swallowed.**

### 3b. Version, help and radio list

```text
$ HOME=<scratch> CHIRP_TESTENV=1 chirpc --version </dev/null
CHIRP py3dev on Darwin localhost 25.5.0 Darwin Kernel Version 25.5.0: … arm64 (Python 3.14.8)
exit=1        # note: --version exits non-zero
```

`chirpc --help` (68 lines; excerpt):

```text
usage: chirpc [-h] [--version] [-s SERIAL] [--list-settings] [-i] [--list-mem]
              [--list-special-mem] [--raw] [--get-mem] [--copy-mem]
              [--clear-mem] [--set-mem-name SET_MEM_NAME]
              [--set-mem-freq SET_MEM_FREQ] … [--set-mem-dup SET_MEM_DUP]
              [--set-mem-offset SET_MEM_OFFSET] [--set-mem-mode SET_MEM_MODE]
              [-r RADIO] [--list-radios] [--mmap MMAP] [--download-mmap]
              [--upload-mmap] [-q] [-v] [--log LOG_FILE] [--log-level LOG_LEVEL]
              [arg ...]
  -s, --serial SERIAL   Serial port (default: mmap)
  -r, --radio RADIO     Radio model (see --list-radios)
  --mmap MMAP           Radio memory map file location
  --download-mmap       Download memory map from radio
  --upload-mmap         Upload memory map to radio
  --set-mem-dup SET_MEM_DUP
                        Set memory duplex (+,-, or blank)
```

```text
$ chirpc --list-radios </dev/null > list-radios.txt     # exit=0
"Supported Radios:" header + 574 driver keys, e.g.
AOR_AR8200, ARRL_Travel_Plus, Abbree_AR-518, … Baofeng_UV-5R, Baofeng_UV-5RH, Baofeng_UV-5RM_Plus,
Baofeng_UV-5R_Mini, Baofeng_UV-82, Baofeng_UV-82HP, Baofeng_UV-82WP, MTC_UV-5R-3, Radioddity_UV-5RX3,
Retevis_RT95, …
```

"Listed by CHIRP" is upstream support only, not Squawk verification.

### 3c. Offline decode of an upstream test image (read-only)

The image came from the pinned source tarball (`tests/images/Baofeng_UV-5R.img`; 380 images in total). It was copied to the scratchpad and made read-only (`chmod 444`).

```text
$ shasum -a 256 tests/images/Baofeng_UV-5R.img uv5r-copy.img
220d85a949bd3370377d411f34d20482ce1513cc0c6b6a632e3722f0db86431c  tests/images/Baofeng_UV-5R.img
220d85a949bd3370377d411f34d20482ce1513cc0c6b6a632e3722f0db86431c  uv5r-copy.img   (6657 bytes)

$ chirpc --mmap uv5r-copy.img --list-mem </dev/null
Memory 0: 146.000000/0.000000 FM () r88.5  c88.5  d023 NN [5.00]
Memory 1: 146.000000split446.000000 FM () r88.5  c88.5  d023 NN [5.00]
Memory 25: 443.000000+5.000000 FM (HTAC1) r88.5  c88.5  d023*NN [5.00]
Memory 26: 147.380000+0.600000 FM (HTAC2) r100.0* c88.5  d023 NN [5.00]
…
Memory 80: 162.400000/0.000000 FM (WX1) r88.5  c88.5  d023 NN [5.00]
… (30 lines shown, list truncated)

$ chirpc --mmap uv5r-copy.img --get-mem 1 </dev/null
Memory 1: 146.000000split446.000000 FM () r88.5  c88.5  d023 NN [5.00]
exit=0

$ chirpc --mmap uv5r-copy.img --list-settings </dev/null | head
group 'basic': {
	abr:4
	beep:False
	mdfa:Frequency
	…
	timeout:30 sec
	txled:Purple
	wtled:Orange
}
group 'advanced': { … }

$ shasum -a 256 uv5r-copy.img      # after all read-only commands
220d85a949bd3370377d411f34d20482ce1513cc0c6b6a632e3722f0db86431c   (unchanged)
```

`chirpc` output is Python `repr`/`__str__` text (e.g. `146.000000split446.000000`, `d023*NN`). It is **not a stable machine-readable format**.

### 3d. Editing hazards observed in `chirpc` (writable scratch copies only, never a radio)

Source `chirp/cli/main.py` lines 413–415 call `radio.save_mmap(options.mmap)` at the end of every path that does not `sys.exit` early, so edits are written in place ("WARNING: All modifications are made in-place" in `README.chirpc`).

```text
# (1) No action flag: the save path is reached, but the bytes were identical for this image
$ cp images/Baofeng_UV-5R.img rewrite-test.img; chmod u+w rewrite-test.img
$ chirpc --mmap rewrite-test.img </dev/null            # exit=0
before: 220d85a9…431c 6657   after: 220d85a9…431c 6657   (cmp: 0 differing bytes)

# (2) A "receive-only" memory created via chirpc becomes TX-capable, and the frequency is mis-scaled
$ chirpc --mmap newmem-test.img --set-mem-name RXONLY --set-mem-freq 162.55 100
$ chirpc --mmap newmem-test.img --get-mem 100
Memory 100: 0.000160/0.000000 FM (RXONLY) r88.5  c88.5  d023 NN [5.00]
$ python -I -c '…get_radio_by_image("newmem-test.img").get_memory(100)…'
mem100 freq 160 duplex '' offset 0 => radio would transmit on 160

# (3) Receive-only cannot be expressed through chirpc
$ chirpc --mmap newmem-test.img --set-mem-dup off 100
ERROR: Invalid duplex value `off'
ERROR: Valid values are: '+', '-', ''
exit=1
```

Findings:

- `--set-mem-freq` is `type=float` and is assigned directly to `Memory.freq`, which is in **Hz**. `162.55` was stored as 160 Hz. Squawk must never drive edits through `chirpc` flags.
- A new memory created by `chirpc` takes `chirp_common.Memory()` defaults: `duplex=""`. **In CHIRP, `duplex=""` means simplex, i.e. transmit on the receive frequency.** It does not mean receive-only. Receive-only is `duplex="off"`, which `chirpc` refuses (`'+', '-', ''` only), and `split` is also not settable. Mapping Squawk `txMHz: null` ⇄ CHIRP `duplex: "off"` is mandatory. Mapping `null` → `""` would be a silent TX-inference bug (AGENTS.md guardrail).

## 4. Supervised Python worker approach (throwaway proof script, scratchpad only)

`scripts/chirp_dump.py` installs nothing. It sets `CHIRP_TESTENV=1`, calls `chirp.directory.import_drivers()`, then `directory.get_radio_by_image(path)`, `radio.get_features()` and `radio.get_memory(n)` over `memory_bounds`. It emits JSON and never calls `save_mmap`, `sync_in` or `sync_out`.

```text
$ HOME=<scratch> venv/bin/python -I scripts/chirp_dump.py uv5r-copy.img </dev/null
{
  "vendor": "Baofeng", "model": "UV-5R", "variant": "", "driver_class": "BaofengUV5RGeneric",
  "import_drivers_seconds": 0.08, "memory_bounds": [0, 127],
  "valid_modes": ["FM", "NFM"], "valid_duplexes": ["", "-", "+", "split", "off"],
  "valid_tmodes": ["", "Tone", "TSQL", "DTCS", "Cross"], "has_settings": true,
  "memsize_bytes": 6472,
  "image_sha256_before": "220d85a949bd3370377d411f34d20482ce1513cc0c6b6a632e3722f0db86431c",
  "image_sha256_after":  "220d85a949bd3370377d411f34d20482ce1513cc0c6b6a632e3722f0db86431c",
  "image_unchanged": true, "non_empty_memories": 37,
  "first_memories": [
    {"number": 0, "name": "", "rx_hz": 146000000, "duplex": "", "offset_hz": 0, "derived_tx_hz": 146000000, "mode": "FM", "tmode": "", "power": "High", "extra_settings": 3},
    {"number": 1, "name": "", "rx_hz": 146000000, "duplex": "split", "offset_hz": 446000000, "derived_tx_hz": 446000000, …},
    {"number": 25, "name": "HTAC1", "rx_hz": 443000000, "duplex": "+", "offset_hz": 5000000, "derived_tx_hz": 448000000, "tmode": "DTCS", "power": "Low", …},
    {"number": 26, "name": "HTAC2", "rx_hz": 147380000, "duplex": "+", "offset_hz": 600000, "derived_tx_hz": 147980000, "tmode": "Tone", "rtone": 100.0, …}
  ],
  "duplex_histogram": {"": 14, "+": 14, "-": 8, "split": 1}
}
```

Notes:

- The `.img` file is 6657 bytes and the radio memory map is 6472 bytes. CHIRP appends a metadata trailer (vendor/model/variant/CHIRP version) to saved images. An immutable "original radio backup" must record which bytes are raw radio memory and which are CHIRP's trailer.
- `get_radio_by_image` uses the trailer metadata when present. Without it, it tries every driver's `match_model()` and swallows exceptions, so model identity from an image is heuristic and is not device verification.
- None of the 37 programmed memories in this upstream test image is `duplex="off"`. Fourteen are simplex (`""`), i.e. TX-capable.

### 4a. Breadth sweep across all 380 upstream test images (read-only copies)

`scripts/chirp_sweep.py` uses the same gettext shim as `chirp/cli/main.py` line 28 (`builtins._ = lambda x: x`). Without it, 17+ drivers fail with `NameError: name '_' is not defined`.

```text
$ cp -R tests/images work/images && chmod -R a-w work/images
$ HOME=<scratch> venv/bin/python -I scripts/chirp_sweep.py work/images </dev/null
{'images': 380, 'decoded': 363, 'failed': 17, 'seconds': 20.9, 'files_changed_on_disk': []}
  BTECH_UV-50X3.img          AttributeError  'UV50X3' object has no attribute '_vfo'
  Baojie_BJ-9900.img         AttributeError  'NoneType' object has no attribute 'memory'
  Kenwood_TK-280.img         NotImplementedError
  Kenwood_TK-3140K.img       AttributeError  'DynamicRadioAlias' object has no attribute '_zone'
  Kenwood_TK-3180K2.img      AttributeError  (same _zone)
  Kenwood_TK-481.img         AttributeError  No attribute system-1 in struct (anonymous)
  Kenwood_TK-7160K.img / TK-8180.img   (same _zone)
  Kenwood_TK-880.img         NotImplementedError
  Kenwood_TK-981.img         AttributeError  No attribute system-1 in struct
  LUITON_LT-725UV.img        AttributeError  'LT725UV' object has no attribute '_vfo'
  Retevis_RA87.img           AttributeError  'DynamicRadioAlias' object has no attribute '_vfo'
  Yaesu_FT-8000R.img / FT-8100.img / FT-8800.img   AttributeError  (memory struct)
  (15 of 17 listed; the harness truncates the list)
stderr: "Image is from version daily-20200710 but we are py3dev" (+ driver FutureWarnings)
```

The 17 failures are consistent with radios that use sub-devices (`get_sub_devices()`), VFO or zone objects, which this naive harness does not handle. CHIRP's own test suite handles these. They are treated as **harness limitations, not CHIRP defects**, and were not investigated further. Drivers also print warnings to stderr, so a worker protocol must keep stdout for protocol frames only.

## 5. Not tested / unknowns

- **No serial or USB I/O was performed.** `--download-mmap` / `--upload-mmap` / `sync_in` / `sync_out` were never invoked. Serial timeouts, cable behaviour, partial reads and cancellation are untested.
- The official CHIRP-next wheel and the macOS app could not be downloaded automatically (Cloudflare challenge). Behavioural differences between this source build and the official wheel are unknown.
- Windows (`pywin32`) and Linux behaviour are untested.
- Whether `save_mmap` on an unmodified image is always byte-identical across drivers is unknown. One image was checked.
- The licence provenance of the 16 header-less files (notably `pyPEG.py`) is unresolved.
- Encode/round-trip fidelity of `set_memory` against the radio's opaque fields was not tested.
