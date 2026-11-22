# Adapter contract v1

**Status:** implemented as types and a supervisor in Phase 0, exercised only against a simulator. No real backend uses it yet. Nothing here enables radio writes.

| Piece | Where |
|---|---|
| Wire protocol (JSON Schema) | `schemas/adapter-protocol-v1.schema.json` |
| Error catalogue (shared by Rust, TypeScript and workers) | `schemas/adapter-error-codes-v1.json` |
| Rust types and parity tests | `src-tauri/src/adapters/protocol.rs` |
| Supervisor (spawn, limits, timeouts, cancellation, policy) | `src-tauri/src/adapters/supervisor.rs` |
| Supervisor tests (16, real child processes) | `src-tauri/src/adapters/supervisor_tests.rs` |
| Reference worker / fault simulator | `adapters/sim/sim_worker.py` (see `adapters/sim/README.md`) |
| UI error normalization | `src/domain/adapterErrors.ts` |

## Process model

One worker process owns one device session. The Rust core spawns it directly: no shell, an explicit argument vector, a scrubbed environment (only `PATH`, temp-dir and Windows `SystemRoot` variables pass through), piped stdio, and `kill_on_drop`. The webview can never spawn or talk to a worker. In Phase 0 no Tauri command constructs a worker at all.

Messages are newline-delimited JSON on stdin/stdout. One request is in flight at a time. `cancel` is the only out-of-band message, and it is a notification with no reply: the targeted request answers `CANCELLED`. Stderr is drained continuously into a bounded tail (64 KiB) for opt-in diagnostics, so a chatty worker can never block on a full pipe.

```text
→ {"v":1,"id":"r3","method":"read_image","params":{"port":"sim://0","expectedModel":"SIM-UV1"}}
← {"v":1,"id":"r3","event":"progress","data":{"done":1,"total":16,"stage":"reading"}}
← {"v":1,"id":"r3","ok":true,"result":{"identity":{…},"imageB64":"…","size":4096,"sha256":"…"}}
→ {"v":1,"id":"c4","method":"cancel","params":{"target":"r3"}}     (notification only)
← {"v":1,"id":"r3","ok":false,"error":{"code":"CANCELLED","message":"…"}}
```

## Methods (complete list)

`hello`, `probe`, `capabilities`, `discover`, `read_image`, `decode`, `cancel`.

There is deliberately **no** `write`, `upload`, `flash`, `transmit` or `exec` method. The Rust `Method` enum cannot represent one, and a test asserts those names fail to deserialize. A worker whose `hello` advertises any method outside this list is refused with `POLICY_VIOLATION`.

`encode` (an in-memory candidate image only) and `readback_compare` arrive in Phase 1 as contract v2 additions. `write` will exist only behind the approval controller (see `APPROVAL-CONTROLLER.md`) and is never callable by the assistant.

## What the supervisor enforces (fail closed)

| Check | Outcome on violation |
|---|---|
| `hello.contractVersion == 1` | `UNSUPPORTED_CONTRACT`, worker killed |
| Line length ≤ 256 KiB (32 MiB for `read_image`/`decode`), enforced while reading without buffering past the limit | `MESSAGE_TOO_LARGE`, killed |
| Valid JSON, `v == 1`, `id` equals the request in flight, no unknown fields at any level, either `ok`+`result` or `ok:false`+`error`, or a well-formed `progress`/`log` event | `PROTOCOL_ERROR`, killed |
| Worker error codes limited to worker-origin codes in the catalogue (a worker cannot claim `TIMEOUT` etc.) | `PROTOCOL_ERROR`, killed |
| `capabilities.write/firmware/transmit` must be the literal `"disabled"`; no self-assigned `squawk-verified` | `POLICY_VIOLATION`, killed |
| Image: strict base64, declared size equals bytes, supervisor-computed SHA-256 equals the worker's claim | `PROTOCOL_ERROR` / `CHECKSUM_MISMATCH` |
| Identity model equals the model the user selected | `WRONG_MODEL` (settings are never reused across models or firmware) |
| Image size equals the model's `imageSize` from `capabilities` | `PARTIAL_READ` (nothing returned or stored) |
| Decoded profile passes the Rust parser and validator (e.g. DMR IDs 1–16777215) | `INVALID_PROFILE`, with rule codes |
| Deadline per call (hello 5 s, default 10 s, read 120 s) | `cancel` sent, then `TIMEOUT` and the worker is killed |
| User cancellation | `cancel` sent; if acknowledged within 750 ms the worker stays usable, otherwise it is killed |
| Stdout EOF or exit before an answer | `WORKER_EXITED` with exit status |

A killed worker is "poisoned": every later call returns `WORKER_EXITED`. **Nothing is retried automatically.** The UI decides what to offer next. Errors never echo raw worker output, which could contain personal data.

## Capabilities and support levels

Support is per exact model: `unsupported`, `unverified`, `upstream-reference`, `experimental`, `squawk-verified`. Workers may report up to `experimental`. `squawk-verified` is assigned only by Squawk from recorded physical evidence in `docs/TEST-MATRIX.md`, bound to vendor + model + hardware revision + firmware + cable + OS + adapter commit. Unknown means unverified; there are no optimistic defaults.

## Events

| Event | Fields | Limits |
|---|---|---|
| `progress` | `done`, `total`, `stage` | `0 < total ≤ 10^7`, `done ≤ total`, stage ≤ 60 characters |
| `log` | `level` (`debug`/`info`/`warn`/`error`), `message` | message ≤ 500 characters |

At most 100 000 events per call. Events after a cancel are dropped.

## Versioning

- `v` in every message is the wire envelope version (always 1). `hello.contractVersion` is the method-set version.
- **Contract v1** (Phase 0): hello, probe, capabilities, discover, read_image, decode, cancel.
- **Contract v2** (Phase 1, CHIRP): adds list_models, identify_image, encode (in-memory candidate) and export_image. `memories` are device memories with a unique integer `number`.
- **Contract v3** (Phase 2, QDMR): adds `encode_profile` (lossless merge of a whole profile into a base codeplug, in memory). `memories` are **entity views** `{key, kind, id, data}` with a unique string `key` and exactly those four fields. Schema: `schemas/adapter-protocol-v3.schema.json`; design: `QDMR-WORKER.md`.
- **Contract v4** (radio test, CHIRP): adds `write_image` (a clone-mode upload with the upstream driver), the worker error `WRONG_MODEL`, `identity.modelConflict` (only on a deliberate "read anyway") and `decodeResult.modelConflict`. `memories` may be numbered (clone radios) or entity views (codeplugs), never mixed. The core sends `write_image` only from the approval-controlled execute path, for models on `policy::WRITE_ALLOWLIST`, after a fresh read matches the original backup (APPROVAL-CONTROLLER.md). Schema: `schemas/adapter-protocol-v4.schema.json`.
- The supervisor accepts contracts 1–4, allows each worker only the methods introduced at or before the contract it declares (advertising a later method poisons the worker at hello; calling one is refused before anything is sent), and validates memory identities by contract. Each service also pins its worker's contract: CHIRP must speak exactly v4, QDMR exactly v3.
- Contracts v1–v3 have no write. Contract v4 has exactly one, `write_image`, gated by the core as above. No version has an erase-all, firmware or transmit method.
- The profile interchange (`profile-v1`…`v3`) is versioned independently of the adapter contract and of any device protocol.
- Additive changes (new optional fields) still bump the contract version, because the supervisor rejects unknown fields.

## Error normalization

All 20 codes, with origin, retryability, title and recovery text, are in `schemas/adapter-error-codes-v1.json`. Rust (`ErrorCode::ALL`) and TypeScript (`ADAPTER_ERROR_CODES`) are both tested against it. The UI shows the catalogue title and recovery and never shows worker text verbatim.
