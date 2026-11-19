# Phase 0 spike evidence — Ollama (local model runner)

- **Date:** 2026-11-19
- **Host:** macOS 26.5.2 arm64
- **Network:** loopback only (127.0.0.1:11434). No models were pulled.
- **Decision record:** [ADR-006](../../../decisions/ADR-006-ollama-integration.md)

## 1. Installation and server

```text
$ ollama --version
ollama version is 0.40.16
$ ls -la /usr/local/bin/ollama
/usr/local/bin/ollama -> /Applications/Ollama.app/Contents/Resources/ollama   (owner root, Nov 3 2025)
$ codesign -dv /Applications/Ollama.app
Identifier=com.electron.ollama
TeamIdentifier=3MU9H2V9Y9
$ spctl -a -vv /Applications/Ollama.app
/Applications/Ollama.app: accepted
source=Notarized Developer ID
origin=Developer ID Application: Infra Technologies, Inc (3MU9H2V9Y9)
$ lsof -nP -iTCP:11434 -sTCP:LISTEN
ollama  88163 you  4u  IPv4 …  TCP 127.0.0.1:11434 (LISTEN)
$ curl -s --max-time 3 http://127.0.0.1:11434/api/version
{"version":"0.40.16"}
```

## 2. Installed models (`ollama list`, `/api/tags`)

```text
NAME                       ID              SIZE      MODIFIED
GLM-4.7-Flash:latest       4475827791a2    19 GB     2 days ago
embeddinggemma-2:740m      eaff2253e2ba    1.3 GB    2 weeks ago
qwen3.5:9b                 56671c2ab938    6.6 GB    2 weeks ago
qwen3.8:27b                aaee06c39dcf    17 GB     6 weeks ago
llama3.1:8b                46e0c10c039e    4.9 GB    7 weeks ago
nomic-embed-text:latest    0a109f422b47    274 MB    7 weeks ago
qwen3-coder:30b            06c1097efce0    18 GB     2 months ago
muse-glimmer:30b-mlx       ef32a55b4976    21 GB     3 months ago
gemma4:26b                 5571076f3d70    17 GB     4 months ago
gemma4:latest              c6eb396dbd59    9.6 GB    5 months ago
minimax-m2.5:cloud         c0d5751c800f    -         9 months ago
llama3.2:latest            a80c4f17acd5    2.0 GB    11 months ago
qwen2.5-coder:7b           dae161e27b0e    4.7 GB    12 months ago
```

`/api/tags` exposes `capabilities` (e.g. `["completion","tools","thinking"]`, `["embedding"]`) and `details.runner` (`ggml`, `llamacpp`, `mlx`) per model. Model choice can therefore be filtered by capability without invoking a model.

### Remote ("cloud") models are listed next to local ones

```json
{
 "name": "minimax-m2.5:cloud",
 "remote_model": "minimax-m2.5",
 "remote_host": "https://ollama.com:443",
 "size": 337,
 "capabilities": ["completion", "tools", "thinking"]
}
```

A request to this model would be served by a remote host through the local daemon. **Talking to `127.0.0.1` is not enough to guarantee local inference.** The Squawk gateway must reject any model whose tag entry has `remote_host`/`remote_model`, per PRD "no remote AI dependencies by default".

## 3. One structured-output request (constrained decoding)

Request (`req.json`, SHA-256 `974ceaafe1e41765407cd887302b6d7f826b722c16c8794525f2ad7393cc0bfa`): model `llama3.2:latest` (3.2B, Q4_K_M), `stream: false`, `keep_alive: 0`, `options: {temperature: 0, seed: 7}`. The `format` is a JSON Schema allowing only `{schemaVersion: 1, summary, actions: [{type: "propose_create_zone", name}]}` with `additionalProperties: false`. The system prompt says that only `propose_create_zone` exists. The user message: "Make a zone called Weekend Hike for my receive channels."

```text
$ /usr/bin/time -p curl -s --max-time 120 -H 'Content-Type: application/json' --data-binary @req.json http://127.0.0.1:11434/api/chat -o resp.json
real 16.17
{"model":"llama3.2:latest","created_at":"2026-11-19T18:53:11.520371Z",
 "message":{"role":"assistant","content":"{\n  \"schemaVersion\": 1,\n  \"summary\": \"Zone Proposal\",\n  \"actions\": [\n    {\n      \"type\": \"propose_create_zone\",\n      \"name\": \"Weekend Hike\"\n    }\n  ]\n}"},
 "done":true,"done_reason":"stop","total_duration":12689122292,"load_duration":10493067125,
 "prompt_eval_count":61,"prompt_eval_duration":232685000,"eval_count":55,"eval_duration":5404522000}
```

Validation (independent `jsonschema` 4.26.0 in a scratch venv; Draft 2020-12):

```text
VALID against request format schema
VALID against repo schemas/agent-plan-v1.schema.json
```

Timing: 10.5 s cold model load and 5.4 s generation for 55 tokens. Phase 3 UX needs progress and cancellation for at least this order of latency on this machine.

## 4. Licences

```text
$ gh api repos/ollama/ollama --jq .license.spdx_id   → MIT
$ gh api repos/ollama/ollama/git/ref/tags/v0.40.16    → d63b702609c4300a2ca07be2bdb0adb9834725e5
LICENSE @ v0.40.16: "MIT License / Copyright (c) Ollama"  (blob 8e3dc978a7ca8c53f56bbedc5b558116140fc02e)
$ ollama show llama3.2:latest --license | head -2
LLAMA 3.2 COMMUNITY LICENSE AGREEMENT
Llama 3.2 Version Release Date: September 25, 2024
```

Model weights carry **their own licences**, separate from Ollama's MIT licence. Squawk must show the selected model's licence and must not bundle or auto-download weights.

## 5. Not tested / unknowns

- One request is **not an evaluation**. Schema-constrained decoding guarantees shape, not semantics (e.g. the right zone name, refusal of out-of-scope requests, prompt injection resistance). The Phase 3 eval suite is still required.
- Behaviour of `format` with `oneOf` schemas (the full agent-plan schema) was not tested; only a single-action schema was used.
- The `tools`/function-calling API was not exercised.
- Behaviour with the daemon stopped, model load failures, mid-generation cancellation and concurrent requests is untested.
- Windows/Linux Ollama installs are untested.
