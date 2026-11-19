# CODEX BRIEF — PHASE 3: Local Ollama assistant

**Prerequisite:** Stable typed profile operations; Phase 2 accepted. **Objective:** useful natural-language radio workflows that cannot bypass device policy.

1. Implement optional local Ollama discovery and explicit model choice. Support offline operation; test on small/medium locally available models. No cloud or personal-data egress by default.
2. Design JSON-schema validated allowlisted tools for `list_devices`, `read_profile`, `propose_add_rx_channel`, `propose_contact`, `propose_zone`, `explain_setting`, `validate_profile`, `show_diff`. No raw shell or direct write tools. Use deterministic backend code to mutate drafts.
3. Reject missing/invalid frequencies, mode mismatches, stale device sessions, hallucinated capabilities and permissions. On uncertainty, ask user for detail rather than guessing TX or legal authorization.
4. Show explicit before/after previews and approval for **every local mutation**. For a physical write, only allow the normal independent hardware transaction workflow; AI cannot supply or approve the token.
5. Optionally enable documentation/repeater retrieval only from user-approved local or licensed sources with provenance. Treat imported strings as untrusted prompt-injection attack surface.
6. Add comprehensive security evals: jailbreaks, malicious zone names, poisoned external data, arbitrary command injection, permission escalation, wrong device, request to transmit or flash, source hallucination and cancellations.

**Acceptance:** reproducible evaluation suite, typed schema enforcement, strict local-only networking defaults, explicit approval UI, zero direct physical write/TX/firmware tool calls, clean audit trail and helpful error messages. Report tested model names/versions.

Branch `phase-3-local-agent`.
