# Floating assistant evidence

Screenshots at 1440 × 900 (dark, plus two light) from `docs/evidence/ui-polish/ui-shots.mjs`, scenes `copilot-*`. The native layer is mocked:
- **Assistant turns:** the recorded Phase 3 turn (`docs/evidence/phase-3/e2e/turn-add-channel.json`, which mentions its original "Eval field kit" profile), or a scripted `suggest_tune` turn for the Signal lab scenes. No model ran.
- **Disconnected state:** the mock reports Ollama as not running.
- **Privacy:** frequencies are blurred unless the scene typed the generic 146.520 MHz calling frequency.

`ui-checks.txt` records automated behaviour checks: keyboard, focus, inert state, launcher visibility on every page, conversation persistence, reject, and the context sent from the library and the Signal lab. See `docs/design/ASSISTANT-COPILOT.md`.
