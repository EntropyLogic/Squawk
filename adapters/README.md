# Engine adapters (no hardware IO in starter)

These adapter folders are research contracts and safe dependency probes, **not** functioning device drivers. They intentionally do not execute radio commands or write to ports. Future workers should use a strictly versioned IPC protocol with JSON-based control messages, binary streaming/file descriptors for large codeplugs/SDR samples, bounded timeouts, cancellation, and Rust policy enforcement.

Target adapter protocol must implement `probe`, `capabilities`, `discover`, `read`, `decode`, `encode`, `validate`, `write`, `readbackCompare` with explicit support statuses. `write` must never be a generic unprotected command.

For safe probes (no installed tools needed):

```sh
python adapters/chirp/probe.py
python adapters/qdmr/probe.py
python adapters/sdrpp/probe.py
python adapters/ai/probe.py
```
