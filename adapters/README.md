# Engine adapters (no hardware IO in starter)

These adapter folders are research contracts and safe dependency probes, **not** functioning device drivers. They intentionally do not execute radio commands or write to ports. Future workers should use a strictly versioned IPC protocol with JSON-based control messages, binary streaming/file descriptors for large codeplugs/SDR samples, bounded timeouts, cancellation, and Rust policy enforcement.

Target adapter protocol must implement `probe`, `capabilities`, `discover`, `read`, `decode`, `encode`, `validate`, `write`, `readbackCompare` with explicit support statuses. `write` must never be a generic unprotected command.

**Phase 0:** contract v1 is specified in [`docs/design/ADAPTER-CONTRACT.md`](../docs/design/ADAPTER-CONTRACT.md) (`hello`, `probe`, `capabilities`, `discover`, `read_image`, `decode`, `cancel`; no `write`). [`sim/`](sim/README.md) is a complete reference worker for a fictional radio, with 17 fault modes used by the Rust supervisor tests. It is not a driver. The probes may run a tool's version/info command (5 s timeout, argument list, no shell) and Ollama's loopback version endpoint, but never enumerate or open devices.

For safe probes (no installed tools needed):

```sh
python adapters/chirp/probe.py
python adapters/qdmr/probe.py
python adapters/sdrpp/probe.py
python adapters/ai/probe.py
```
