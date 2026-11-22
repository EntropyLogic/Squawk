# Architecture and module boundaries

## Stack (proposed target)
**Tauri 2 desktop shell** + React/TypeScript UI + Rust orchestration/runtime + local SQLite. Hardware engines are isolated processes/plugins rather than a reimplementation of their protocols. Mac Apple Silicon first; build for Windows and Linux with OS-specific permission rules.

```text
React UI (Squawk brand, accessible settings, clear demo/live state)
    | typed invoke/events only; never direct Python/USB from webview
Tauri Rust core / policy engine
    |-- Profile store, migrations, immutable backups, audit journal
    |-- Typed commands, capability checks, write approval token
    |-- Device discovery/locks + adapter manager
    |-- CHIRP worker (Python, read/download/write behind gates)
    |-- DMR adapter (QDMR/dmrconf, controlled subprocess)
    |-- SDR worker (same executable, --squawk-sdr-worker: run-time SoapySDR, RX only, native DSP; Phase 4)
    |-- Ollama gateway (localhost only, constrained output schemas)
    '-- Future sources: repeater services (explicit consent), APRS, Hamlib
```

## Why adapters instead of one big fork
CHIRP is Python, QDMR is C++/Qt with `dmrconf`, SDR++ is C++/ImGui. Copying all into one executable multiplies build failures, platform coupling and license complexity. Prototype each narrow integration first; decide when in-process linking, separate commands, or reimplementing a minimal API is justified. SDR++ is **not** assumed to expose a ready-to-use embeddable waterfall UI/API.

## Mandatory adapter contract v1
Each adapter implements:
- `probe()` → installed version, OS, binary/dependency availability, no device modifications.
- `capabilities()` → explicit per-device read / backup / write / firmware / SDR flags; no optimistic defaults.
- `discover()` → candidate VID/PID/serial/ports with permission state (never equate connection with verified support).
- `read(device)` → immutable unmodified bytes + image hash + metadata; report errors, never fill missing data.
- `decode(image, identity)` → canonical profile + unrepresented opaque vendor fields; errors on data loss.
- `encode(profile, baseImage, identity)` → in-memory candidate image only, no hardware write.
- `validate(candidate, identity)` → structural, model, capacity, frequency, firmware-specific restrictions.
- `write(approvalToken, candidate)` → requires Rust policy gate; no AI direct access, device identity rechecked, operator confirmation, progress and recovery.
- `readbackCompare()` → byte- or semantic-equivalent verification per model, with unsupported fields reported.
- `cancel()` → safe where protocol supports it; never cut power mid-write casually.

All commands are typed, progress/cancellation-aware, auditable, OS-specific, time-limited. **Phase 0 status:** contract v1 (`docs/design/ADAPTER-CONTRACT.md`) defines `hello/probe/capabilities/discover/read_image/decode/cancel`, and the Rust supervisor enforces it. It is exercised **only against a protocol simulator** (`adapters/sim/`); no real backend is connected, no Tauri command starts a worker, and `write` does not exist in the contract. `encode`/`validate`/`readbackCompare`/`write` remain Phase 1+ (write only behind `docs/design/APPROVAL-CONTROLLER.md`).

## Data architecture
Shared `RadioProfile` (`src/domain/types.ts`, `schemas/profile-v1.schema.json`) holds channels, optional TX, DMR contacts and zones; versioned and separate from vendor codeplug bytes. This initial schema is intentionally narrow. During Phase 0, complete lossless extension planning for vendor-specific data without prematurely claiming full fidelity.

SQLite is implemented as of Phase 0 (ADR-005, `docs/design/BACKUPS.md`). Keep: profile revisions, independently versioned source data, model/firmware, immutable original binary image SHA-256, user-approved derived write image, write receipt, readback hash, and recovery instructions. Encrypt stored sensitive data if that feature is offered; do not mislabel `localStorage` as secure.

## Adapter versioning and capability matrix
An adapter's reported support is bound to exact `vendor + model + hardware revision + firmware version + cable/interface + platform + adapter commit`. Device capabilities may vary. Treat unknown as unverified. Version interchange schema separately from device protocol version.

## Agent design
Model → strict JSON tool request → schema validation → policy validator → draft-only pure operation → reviewable diff → explicit user approval → deterministic engine → optional gated IO. Tools never accept arbitrary shell commands or raw subprocess arguments.

Examples of allowlisted tools: `list_devices`, `read_profile`, `search_local_channels`, `propose_add_channel`, `propose_create_zone`, `propose_rename_profile`, `validate_draft`, `generate_diff`. Later, `request_radio_write` is a **request for user approval**, not a write tool.

## Cross-platform concerns
- macOS: driver permissions, signed/notarized distribution, serial device list, Xcode SDKs.
- Windows: COM ports/USB drivers, unsigned-driver complications, sidecar binaries.
- Linux: udev rules, ModemManager interference, least privilege (avoid blanket MODE=666 in installer).
- SDR: dedicated worker threads/processes, backpressure on FFT, audio permissions, receiver driver detection.

## Trust boundaries
Browser/Webview UI is not trusted for hardware safety decisions; Rust policy module is authoritative. Local model JSON is untrusted. Third-party drivers and device data are untrusted. Device firmware metadata is not proof of device identity unless verified against approved model-specific methods.

## First proof
Phase 0 planned a real CHIRP read-only dump on one user-owned radio, a QDMR read-only export on a second radio, and an SDR++/SoapySDR receive-only hardware spike. **No hardware was available, so these are BLOCKED.** Offline spikes (CHIRP image decode, SoapySDR discovery, Ollama on loopback; QDMR from source only) informed provisional ADRs in `docs/decisions/`. The hardware reads move to the Phase 1/2/4 entry tasks.
