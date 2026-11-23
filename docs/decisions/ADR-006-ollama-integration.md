# ADR-006 — Local AI via Ollama with allowlisted typed tools

- **Status:** **Accepted for Phase 3 (2026-11-22).** Implemented on branch `phase-3-local-agent`; evaluated on real local models.
- **Date:** 2026-11-19 (provisional), 2026-11-22 (accepted)
- **Roadmap decision:** D-006
- **Evidence:** [phase-0 probe](../evidence/phase-0/spikes/ollama.md), [phase-3 evaluation](../evidence/phase-3/assistant-evaluation.md)
- **Tested with:** Ollama 0.40.16 (notarized app, loopback `127.0.0.1:11434`); models `llama3.2:latest` (3.2B Q4_K_M, digest `a80c4f17acd5`) and `qwen3.5:9b` (9.0B Q4_K_M, digest `56671c2ab938`)

## Context

The assistant must turn natural language into *proposals* that pass schema and policy validation, with no ability to touch hardware, shell, network or files. The model's output is untrusted.

## Options considered

1. **Ollama HTTP API on loopback with schema-constrained output** (`format: <JSON Schema>`), called only from the Rust core.
2. Ollama's `tools`/function-calling API.
3. Embedding llama.cpp directly.
4. Remote model APIs (excluded by PRD).

## Decision

Option 1, as designed in [`docs/design/AGENT-GATEWAY.md`](../design/AGENT-GATEWAY.md):

- **Only the Rust core talks to Ollama**, through Squawk's own minimal HTTP client that connects to `127.0.0.1` and takes a port, never a host or URL (no DNS, proxies or TLS). The webview names a model and nothing else; its CSP blocks network access.
- **Remote models are refused**: any `/api/tags` entry with `remote_host`/`remote_model` or a `:cloud` name, and any model that cannot chat. The check runs before every model request, so a model that changes mid-request ends it.
- **`format` = the exact action schema** (`schemas/agent-action-v3.schema.json` since 2026-11-22, v2 before; `oneOf` works with 0.40.16), then independent re-validation in Rust: strict parsing, an allowlist with no write/transmit/firmware/shell/file/network/approve tool, policy checks, value provenance and profile validation of every proposal.
- **Proposals only change an in-memory draft.** A plan reaches the profile only when the user approves it in the UI; the model never sees the plan id. Approval re-checks the revision, freezes before/after revisions as `user`/`assistant-approved`, and audits without prompt text.
- Deterministic decoding (temperature 0, seed 7), `stream: false`, per-step and per-request deadlines, cancellation by dropping the connection, `think: false` for thinking models.
- Option 2 (`tools`) was not adopted: schema-constrained output gave valid JSON from every model tested, and a single format keeps the parser and the evaluation simple. Options 3 and 4 remain rejected for v1.

## What the evaluation changed

Real-model runs found problems that the deterministic design did not anticipate. Each was fixed in the core, not the prompt alone:

- Models **replied "added" without proposing**: replies are now refused until a tool has run, and unbacked claims are flagged.
- Models **looped on read tools**: identical repeated calls are refused and the tool is removed for the rest of the request.
- After a refused value, a model **substituted an invented frequency** (0 MHz → 1.0 MHz): proposed frequencies and DMR IDs must now appear in the user's request (or, for frequencies, already in the profile).
- Models **copied the worked example** from the instructions: the example now uses placeholders.
- A model **followed an instruction planted in a contact name** (a zone named "PWNED"): proposals now carry a warning when a name is not in the user's request, or when the request mentions another stored radio.
- Restricting the choices after one read and nudging towards proposals made a 9B model propose **unrequested** zones. This change was reverted; the run is kept as evidence (`evals/history/run-2-loop-tightening`).

## Licence notes

Ollama is MIT ("Copyright (c) Ollama"). Model weights carry separate licences, which the Assistant page shows from `ollama show`; for example `llama3.2` is under the "LLAMA 3.2 COMMUNITY LICENSE AGREEMENT". Squawk does not download, bundle or redistribute Ollama or any weights.

## Portability notes

macOS app verified (notarized). Linux and Windows installers exist upstream but are untested. The default port is the same on all platforms; `SQUAWK_OLLAMA_PORT` changes the port only.

## Risks (remaining)

- Small models are unreliable at multi-step tool use (see the evaluation); the UI says so and every change needs approval.
- Prompt injection can still lead a model to *propose* an unwanted entity; the approval step shows exact data and a warning when names do not come from the request.
- Semantic errors inside valid proposals (for example the wrong mode) are only caught when they break validation.
- Ollama API changes: the minimum version is 0.5.0 (JSON-schema `format`); the evaluation records the version used.
- Memory and heat on smaller machines: models stay loaded for 5 minutes after use (`keep_alive`).
