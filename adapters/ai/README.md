# Local agent integration research

Target: an optional installed Ollama on loopback, with a user-selected model. All model output is untrusted; only declarative allowlisted JSON tools may be proposed. Never permit shell, direct USB, hardware writing, TX, flash or auto approvals. The front-end assistant is currently a **deterministic parser demo**, not Ollama.

Phase 0 spike result ([evidence](../../docs/evidence/phase-0/spikes/ollama.md), [ADR-006](../../docs/decisions/ADR-006-ollama-integration.md)):

- Ollama 0.40.16 (MIT) listens on `127.0.0.1:11434`. One `format`-constrained request to `llama3.2` returned JSON that validated against `schemas/agent-plan-v1.schema.json`. That is one sample, not an evaluation.
- **Remote "cloud" models are listed alongside local ones** (`remote_host: https://ollama.com:443`). The Phase 3 gateway must reject them; a loopback endpoint does not prove local inference.
- Model weights have their own licences (e.g. the Llama 3.2 Community License). Never bundle or auto-download them.

`probe.py` only calls `GET http://127.0.0.1:11434/api/version` (hard-coded loopback, proxies ignored, 2 s timeout). It never lists or invokes models.
