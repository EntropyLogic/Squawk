# CHIRP worker and adapter contract v2 (Phase 1), v4 since the radio test

> **Since 2026-11-22 the CHIRP worker speaks contract v4:** it adds `write_image` and the wrong-model check. See ADAPTER-CONTRACT.md, APPROVAL-CONTROLLER.md and docs/compatibility/MODEL-CHECK.md. The v2 notes below remain accurate for the read-only methods.

**Status:** Phase 1 specification. Writes stay out of the contract: there is no `write`/`upload`/`sync_out` method. A real radio write is only added after an operator-supervised physical test (docs/prompts/PHASE-1.md item 5).

## Distribution and launch (Phase 1 decision)

CHIRP is **user-provisioned, not bundled**. `scripts/chirp-dev-setup.sh` downloads the pinned source tarball, verifies its SHA-256, extracts it, and creates a venv with hash-pinned dependencies under `${SQUAWK_CHIRP_HOME:-$HOME/.cache/squawk/chirp}/86e9d31cd34f2caaf2a63e064810e2a9e52b1645/{src,venv}`. Nothing from CHIRP enters this repository. Bundling remains an open decision (ADR-002).

| Item | Value |
|---|---|
| Pinned upstream | kk7ds/chirp `86e9d31cd34f2caaf2a63e064810e2a9e52b1645`, tarball SHA-256 `6febc381d65823762fc6d493b75b4d869815ebda38e70d5ece14229d85ba20be` |
| Runtime deps | `pyserial` only (drivers do not import `requests`/`suds`/`yattag`/`lark`; those are used by `chirp.sources`/`chirp.wxui`, which the worker never imports) |
| Command | `<venv>/bin/python -I -B adapters/chirp/chirp_worker.py --chirp-src <src>` |
| Environment (set by supervisor) | scrubbed; `CHIRP_TESTENV=1`; `HOME=<per-session temp dir>` |

The worker must, before importing CHIRP:

- insert `--chirp-src` into `sys.path` (with `-I`, `PYTHONPATH` is ignored);
- replace `socket.socket`/`socket.create_connection` with functions that raise, so no network is possible;
- never import `chirp.sources`, `chirp.wxui`, `chirp.cli` or `chirp.bandplan*`;
- import only `chirp.directory`, `chirp.chirp_common`, `chirp.errors`, `chirp.memmap` and `chirp.drivers.*` (via `directory.import_drivers()`).

Stdout is reserved for protocol frames. CHIRP logging goes to stderr.

## Contract v2 wire changes (from v1)

The envelope (`v: 1` per message) is unchanged. `hello.contractVersion` is **2**. The method set is v1's plus `list_models`, `identify_image`, `encode` and `export_image`. The Rust supervisor accepts contract 1 or 2 and allows only the methods that version defines.

### `hello`
`{"contractVersion":2,"adapter":{"id":"chirp","name":"CHIRP worker","version":"0.2.0"},"upstream":{"name":"CHIRP","version":"86e9d31cd34f2caaf2a63e064810e2a9e52b1645","license":"GPL-3.0"},"methods":[...],"simulated":false}`. `upstream.version` is read from the source tree (a `SQUAWK_PIN` file written by the setup script); `null` if unknown.

### `probe`
`{"installed":true,"version":"86e9d31…","details":{"python":"3.14.8","pyserial":"3.5","drivers":<count>}}`

### `list_models` (new)
`{}` → `{"models":[{"id":"Baofeng_UV-5R","vendor":"Baofeng","model":"UV-5R","variant":"","cloneMode":true}, ...]}`. Sorted by id. `id` is `chirp.directory.radio_class_id(cls)` and is the model string used everywhere else.

### `capabilities`
Params `{"model": id}`. Result: v1 fields plus `features`:

```json
{"model":"Baofeng_UV-5R","imageSize":null,"read":"upstream-reference","decode":"upstream-reference","encode":"upstream-reference",
 "write":"disabled","firmware":"disabled","transmit":"disabled","sdrReceive":"unsupported","notes":"…",
 "features":{"memoryBounds":[0,127],"validModes":["FM","NFM"],"validTmodes":["","Tone","TSQL","DTCS","Cross"],
   "validDuplexes":["","-","+","split","off"],"validCrossModes":["Tone->Tone", "..."],"validNameLength":7,
   "validCharacters":"…","validBands":[[136000000,174000000],[400000000,520000000]],"validSkips":["","S"],
   "hasSettings":true,"rxOnlyRepresentable":true}}
```

`imageSize` is `null` for CHIRP (download size varies by firmware). `rxOnlyRepresentable` is `"off" in valid_duplexes`. Support levels never exceed `upstream-reference` until physical evidence exists.

### `discover`
Lists serial ports with `serial.tools.list_ports.comports()` **without opening them**. Each candidate: `{"port": device path, "description", "vid", "pid", "permission": "ok"|"denied"|"unknown", "simulated": false}`. `permission` comes from `os.access(port, R_OK|W_OK)` on POSIX and is `"unknown"` elsewhere.

### `read_image`
Params `{"port": path, "expectedModel": id}`.

1. Open with `serial.Serial(port, baudrate=cls.BAUD_RATE, timeout=0.25, rtscts=cls.HARDWARE_FLOW, exclusive=True)`, mirroring how CHIRP's UI opens ports.
2. Instantiate `cls(pipe)` and set `status_fn` to emit `progress` events (`done`/`total` from CHIRP Status `cur`/`max`, `stage:"reading"`).
3. Call `sync_in()`.

Cancellation: `status_fn` raises when cancel is flagged; the port is always closed in `finally`.

Result: `{"identity":{"vendor","model":id,"firmwareVersion":str|null,"hardwareRevision":null},"imageB64":<raw mmap bytes radio.get_mmap().get_packed()>,"size","sha256"}`.

Errors:

| Condition | Code |
|---|---|
| Port missing | `DEVICE_NOT_FOUND` |
| `EACCES` | `PERMISSION_DENIED` |
| Exclusive lock / `EBUSY` | `BUSY` |
| `errors.RadioNoContactLikelyK1`, or no response | `DISCONNECTED` (message says no response) |
| CHIRP `RadioError` mid-transfer, or I/O error after the first block | `DISCONNECTED` |
| Wrong model ident rejected by the driver | `INVALID_IMAGE` (message from CHIRP, sanitized) |
| Cancel | `CANCELLED` |
| Anything else | `INTERNAL` |

**Never retry.**

### `identify_image` (new)
Params `{"imageB64": <bytes of a CHIRP .img file or raw mmap>}`. Detects the model with CHIRP's own logic (metadata `rclass`, else `directory.get_radio_by_image` on a temp file in the session dir).

Result: `{"model": id|null, "vendor", "modelName", "variant", "hasMetadata": bool, "metadata": {"chirp_version"?, "rclass"?, "vendor"?, "model"?, "variant"?}, "rawSize": int}`. Detection is a hint: the user must confirm the model.

### `decode`
Params `{"model": id, "imageB64"}`. The image may be raw mmap or `.img` with a metadata trailer (strip `chirp_common.FileBackedRadio.MAGIC` + metadata). If metadata `rclass` names a different driver → `INVALID_IMAGE`. Load with `cls(memmap.MemoryMapBytes(raw))`.

Result:

```json
{"profile": <profile v2, see mapping>, "memories":[<memory>...], "unmapped":[{"number":12,"reason":"mode USB not representable"}],
 "opaque":{"rawSize":6472,"hasSettings":true,"settingsCount":57}}
```

`<memory>` is the lossless view of every non-empty memory in `memoryBounds`, plus empty ones as `{"number":n,"empty":true}`:

```json
{"number":0,"empty":false,"freqHz":146520000,"duplex":"off","offsetHz":0,"name":"CALL","mode":"FM","tmode":"",
 "rtone":88.5,"ctone":88.5,"dtcs":23,"rxDtcs":23,"dtcsPolarity":"NN","crossMode":"Tone->Tone","power":"High","skip":"",
 "tuningStep":5.0,"extra":{"<setting name>":"<str(value)>"}}
```

### `encode` (new; in-memory only, never touches a port)
Params `{"model": id, "imageB64": <base image>, "set":[<profile v2 channel with slot>...], "erase":[<slot>...]}`.

For each `set` channel:

1. Load the base memory and compute its Squawk mapping.
2. **Change only the CHIRP fields whose Squawk field differs**: a lossless merge. Fields Squawk does not model (power, priority skip `P`, extra settings, tuning step) keep their base value.
3. For a previously empty slot, start from `chirp_common.Memory()` with `number=slot`.

`erase` sets those slots empty. Slots in neither list are untouched.

The worker then:

1. runs `radio.validate_memory(mem)` for each changed memory;
2. calls `set_memory`;
3. serializes the candidate with `get_mmap().get_packed()`;
4. **decodes the candidate in a fresh driver instance**;
5. returns `{"imageB64","size","sha256","memories":[<memory> for changed slots, decoded from the candidate],"messages":[{"number":n,"level":"error"|"warning","text":"…"}]}`.

Text is sanitized (no paths). It returns an error code only for malformed input (`INVALID_IMAGE` for an unknown model or bad image; `UNSUPPORTED` for a slot outside `memoryBounds`).

### `export_image` (new)
Params `{"model", "imageB64"}` → `{"imageB64": <CHIRP-loadable .img = raw mmap + MAGIC + base64(JSON metadata)>, "fileName":"<Vendor>_<Model>_<sha256[:12]>.img"}`. It writes into the session temp dir only (`radio.save_mmap(tmp)`), then reads the bytes back. This export is what restore instructions tell users to open in upstream CHIRP.

## Mapping: CHIRP memory ⇄ Squawk profile v2 channel

| Squawk | CHIRP | Rule |
|---|---|---|
| `slot` | `number` | always set on decode |
| `id` | — | `"m<number>"` on decode |
| `name` | `name` | `rstrip()`; empty name → `"CH <number>"` (decode only; encode writes the user's name, and CHIRP may truncate/uppercase, so `validate_memory` warnings are surfaced) |
| `rxMHz` | `freq` | Hz/1e6 |
| `txMHz` | `duplex`/`offset` | `off` → `null`; `""` → rx (simplex: **transmits**); `+`/`-` → rx ± offset; `split` → offset. Any other duplex → memory goes to `unmapped`. **Encode:** `null` → `duplex="off"`; if `off` is not in `valid_duplexes`, emit an **error** message `"radio cannot store receive-only memories"` and leave the memory unchanged. Equal tx → `""`. Otherwise: if the base memory's computed TX equals the requested TX, keep the base duplex/offset; else `+`/`-` with `offset=abs(tx−rx)` when that duplex is valid and `abs(tx−rx) ≤ 70 MHz`, else `split` with `offset=tx`, else error. |
| `mode` | `mode` | identical names for FM, NFM, WFM, AM, NAM, USB, LSB, CW, DV, DIG, DMR (M17 has no CHIRP mode). Any other CHIRP mode → `unmapped` |
| `txSquelch` / `rxSquelch` | `tmode`, `rtone`, `ctone`, `dtcs`, `rx_dtcs`, `dtcs_polarity`, `cross_mode` | `""` → none/none. `Tone` → tx ctcss(rtone)/none. `TSQL` → ctcss(ctone)/ctcss(ctone). `DTCS` → dcs(dtcs, pol[0])/dcs(dtcs, pol[1]) (CHIRP DTCS uses the same code both ways; `rx_dtcs` only in Cross). `Cross` per `cross_mode`: `Tone->Tone` → ctcss(rtone)/ctcss(ctone); `Tone->` → ctcss(rtone)/none; `->Tone` → none/ctcss(ctone); `DTCS->` → dcs(dtcs,p0)/none; `->DTCS` → none/dcs(rx_dtcs,p1); `Tone->DTCS` → ctcss(rtone)/dcs(rx_dtcs,p1); `DTCS->Tone` → dcs(dtcs,p0)/ctcss(ctone); `DTCS->DTCS` → dcs(dtcs,p0)/dcs(rx_dtcs,p1). `TSQL-R`/`DTCS-R` → `unmapped`. Polarity char `N`→`N`, `R`→`I`. **Encode** picks the simplest tmode that represents the pair (none, `Tone`, `TSQL` when tx==rx ctcss, `DTCS` when tx==rx dcs code, else `Cross` + `cross_mode`). If the needed tmode/cross_mode is not valid for the radio → error message, memory unchanged. Non-standard tones from a radio (not in the 50) → memory `unmapped`. |
| `scanSkip` | `skip` | `""` → false, `S` → true, `P` → false. On encode, a base `P` is kept unless the user changed `scanSkip`. |
| `source` | — | `"import"` on decode |
| — | power, tuning_step, extra, immutable fields | preserved from base (lossless) |

The decoded profile: `{"schemaVersion":2,"id":"radio-<sha256[:12]>","name":"<Vendor> <Model> image","revision":1,"targetRadioModel":id,"channels":[...sorted by slot],"contacts":[],"zones":[],"updatedAt":<now, RFC 3339 Z>}`.

## Tests the worker must ship (`adapters/chirp/test_chirp_worker.py`)

They use the pinned CHIRP source, and skip with a clear message only when `SQUAWK_CHIRP_HOME` setup is absent. CI runs the setup script.

- Decode upstream test images from the pinned tarball's `tests/images/` (at least UV-5R plus two other vendors), read in place, never copied into the repo. The image SHA-256 is unchanged afterwards.
- `encode` with no changes produces a byte-identical image. Changing one channel's name only changes that memory; all other memories decode identically. RX-only maps to `off`. On a radio without `off`, RX-only gives an error message. Squelch round trips for every mapping row that the radio supports.
- **UV-5R serial emulator** (`adapters/chirp/uv5r_emulator.py`, pty-based, POSIX only, test-only, never imported by the worker): serves a test image over the clone protocol. `read_image` over the pty returns bytes equal to the image's first 0x1948 bytes. Faults: silent radio → `DISCONNECTED` (no response); cable pull mid-transfer → `DISCONNECTED`; garbage → `DISCONNECTED`/`INVALID_IMAGE`; stall → `DISCONNECTED` within seconds (driver 1 s timeouts); cancel → `CANCELLED`; port opened exclusively elsewhere → `BUSY`; wrong ident magic → error, no retry loop beyond the driver's own ident list.
- Source scan: the worker imports no forbidden CHIRP modules, and the socket guard is installed before any CHIRP import.

## Coverage additions (2026-11-20)

These were added after sweeping every CHIRP driver through Squawk (`docs/compatibility/CHIRP-COVERAGE.md`).

- **Image bytes are what CHIRP writes to a file.** Images are serialized with the driver's `save_mmap()` (clone mode) or `save()` (file formats), with the metadata trailer stripped. They are not taken from `get_mmap().get_packed()`. For most drivers these are identical, but the Icom ID-5100 and IC-2730 hold a different in-memory representation that does not reload. This applies to device reads as well as encodes.
- **`get_features()` is called on every fresh driver instance** before `get_memory()`, as CHIRP's UI does. Without it, the Icom IC-E90 is not initialised.
- **Fixed fields.** When a driver marks a field immutable on a memory (regulated GMRS/FRS/PMR channels), the change is reported as an error ("the radio fixes … on this memory") and the memory is left unchanged.
- **File-based formats** (CHIRP `FileBackedRadio` that is neither clone nor live; e.g. the Yaesu FTX-1 and TYT TH-7800/9800 files, plus CSV formats) support identify, decode, encode and export. `read_image` refuses them: there is no serial read.
- **Live-mode radios** (36 drivers, e.g. Kenwood TM-V71/TM-D710/TH-D72/TH-D74, Icom IC-7300/IC-9700):
  - `read_image` reads every memory over serial with progress and cancellation. The result is a **logical snapshot**: `SQKLIVE1\n` followed by canonical JSON `{"format":"squawk-chirp-live-snapshot","version":1,"model":<id>,"memories":[<memory view>…]}`. It is stored, hashed and immutable like any image. Radio-wide settings are not included.
  - Decode and encode run over the snapshot through `LiveSnapshot`, a radio-like object. Features and CHIRP validation come from an offline driver instance (`cls(None)`).
  - If a driver needs the radio to validate (AOR AR8200), the change is blocked offline.
  - Export is **CHIRP Generic CSV**, which upstream CHIRP can import and upload to the radio.
  - A snapshot from another model is refused.
- **Read timeouts are inactivity-based.** Every progress event extends the deadline, which is 60 s idle with a 30-minute hard cap. A real live-mode read takes minutes: CHIRP's Kenwood driver waits about 0.1 s per command.
- **Test doubles:** `adapters/chirp/kenwood_live_emulator.py` is test-only. It emulates the TM-D710/TM-V71 live protocol on a pty, formats memory lines with CHIRP's own `_make_mem_spec`, and refuses all writes.
