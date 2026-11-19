# ADR-006 — Local AI via Ollama with allowlisted typed tools

- **Status:** Provisional. Phase 0 capability probe done; Phase 3 implementation and evals pending.
- **Date:** 2026-11-19
- **Roadmap decision:** D-006
- **Evidence:** [docs/evidence/phase-0/spikes/ollama.md](../evidence/phase-0/spikes/ollama.md)
- **Observed:** Ollama 0.40.16 (tag commit `d63b702609c4300a2ca07be2bdb0adb9834725e5`), notarized Developer ID app, listening on `127.0.0.1:11434` only

## Context

The assistant must turn natural language into *proposals* that pass schema and policy validation, with no ability to touch hardware, shell, network or files. The model's output is untrusted.

## Options considered

1. **Ollama HTTP API on loopback with schema-constrained output** (`format: <JSON Schema>`), called only from the Rust core.
2. Ollama's `tools`/function-calling API.
3. Embedding llama.cpp directly.
4. Remote model APIs (excluded by PRD).

## Observed evidence

- `/api/version` and `/api/tags` work on loopback. Tags expose per-model `capabilities` (`completion`, `tools`, `thinking`, `embedding`, `vision`) and runner type, so the gateway can pick a model without invoking it.
- **Remote models appear in the same list**: `minimax-m2.5:cloud` has `remote_host: "https://ollama.com:443"`. A loopback endpoint does not guarantee local inference.
- One constrained request (`llama3.2:latest`, temperature 0, seed 7, single-action schema) returned JSON that validated against both the request schema and the repo's `schemas/agent-plan-v1.schema.json`. Latency was 16.2 s total, of which 10.5 s was cold load.

## Decision (provisional)

Adopt **option 1**, with these binding rules for Phase 3:

- Only the Rust core talks to Ollama. The webview never does. The endpoint is fixed to loopback (`127.0.0.1`/`::1`); a user-configured URL that is not loopback is rejected. Environment HTTP proxies are ignored for this client.
- **Reject remote models.** Any `/api/tags` entry with `remote_host` or `remote_model`, or a `:cloud` tag, is not selectable. The model is re-checked immediately before each request.
- Send `format` with the exact Squawk action schema. Then **re-validate independently** in Rust (schema plus policy). Constrained decoding is treated as a convenience, never as validation.
- `stream: false` for proposals (or a streamed request with a size cap), with a request timeout and user cancellation. Show load progress, because cold load took about 10 s here.
- Show the selected model's licence (`ollama show <model> --license`). Squawk never downloads or bundles weights.
- Option 2 (`tools`) may be evaluated in Phase 3, but tool calls are still parsed only into typed proposals. Options 3 and 4 are rejected for v1.

## Licence notes

Ollama is MIT ("Copyright (c) Ollama", LICENSE at v0.40.16). Model weights carry separate licences; for example, `llama3.2` is under the "LLAMA 3.2 COMMUNITY LICENSE AGREEMENT". Squawk calls Ollama over HTTP and does not redistribute it.

## Portability notes

macOS app verified here (notarized). Linux and Windows installers exist upstream but are untested. The default port is the same on all platforms.

## Risks

- Prompt injection through imported radio data or repeater names.
- Semantic errors inside schema-valid output.
- Users with only cloud models installed.
- Latency and memory pressure on smaller machines.
- Ollama API changes between versions: pin the minimum version and test `format` support.

## Unknowns / not tested

- `format` with `oneOf` (multi-action) schemas.
- The `tools` API.
- Cancellation mid-generation.
- Daemon-down and model-missing errors.
- Concurrent requests.
- Adversarial and eval suites (Phase 3 gate).
- Non-macOS installs.
