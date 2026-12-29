# AGENTS.md — Squawk engineering rules (Codex / Claude Code / other agents)

## Product mission
Build a modern, free, GPLv3 open-source, **local-first** desktop app for analog programming, DMR codeplugs, SDR, and a local natural-language radio assistant. The long-term vision covers Phases 0–5; work incrementally and never claim planned integrations are working.

## Precedence
1. Protect radio hardware, operator safety, permission boundaries and user backups.
2. Preserve original upstream licenses/attribution and avoid pretending an integration exists.
3. Follow current phase's acceptance gates and retain passing tests.
4. Preserve approved Squawk parrot SVG assets in `public/brand` exactly; do not redraw them.
5. Prefer reliable abstractions over UI-only features that imply hardware support.

## Absolute guardrails
- Do not issue an RF transmission or flash firmware from AI or background routines.
- Do not send USB/serial commands to a physical radio unless the user explicitly approves the exact target device, proposed diff, backup, and operation in the UI. The current starter has no such capability; leave hardware writes disabled until Phase 1/2 gates pass.
- Do not let LLM responses run arbitrary executables or directly call USB, shell, network, or filesystem capabilities. Model output is untrusted and must be parsed against allowlisted typed tools.
- Never infer a transmit frequency from a receive frequency, silently change a radio's identity, or silently reuse codeplug settings from a different hardware/firmware variant.
  - **Owner-approved exception (ADR-008, 2026-11-23):** new channels on *amateur* frequencies default to transmitting, either simplex or on a repeater's input and access tone *as listed* in the user's repeater lists. The operator is responsible for their licence privileges.
  - **Limits of the exception:** it is switchable in Settings. It never applies to non-amateur frequencies, and it never bypasses the write preview, typed approval or allowlist.
  - **The assistant:** the model never supplies transmit values. For assistant proposals, the core adds them only from data: a listed repeater input, the reference list, or a frequency the user typed.
- On all IO failures: do not retry writes automatically; preserve a rollback plan and user-visible diagnostic.
- No cloud telemetry, tracking, scraping or remote AI dependencies by default.
- Do not claim regulatory compliance. Help operators understand the restrictions, but never treat an AI-generated validation as legal permission to transmit.
- Use a physical-device compatibility matrix with firmware, cable, OS, read, edit, write, readback, and recovery evidence. 'Upstream supports it' != 'Squawk verified'.
- Do not disable tests to make a milestone pass.

## Working practices
- Read `docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/SAFETY.md`, `docs/ROADMAP.md`, and current `docs/prompts/PHASE-N.md`.
- One feature/milestone branch per phase; small commits, test results, screenshots, short QA report, compatibility notes.
- Device adapter changes must use typed contracts; update `schemas/`, TypeScript domain, fixtures, tests, and docs together.
- Use async processes with timeouts and cancellation for device and SDR workers; never block the UI. Scrub personal data in logs.
- Keep UI demo mode unmistakable. Disable controls instead of using fake live success.
- Never vendor CHIRP, QDMR, SDR++ or other upstream source until license audit and integration mode are recorded.
- Preserve cross-platform intent: macOS Apple Silicon first, then Windows and Linux. No privileged global service required for normal operation.
- Use signed app installers after normal release checks; no automatic firmware updater in v1.

## Initial actions for Codex
1. Run `npm install`, `npm run check`, `npm run test`, `npm run build`. Fix genuine failures, document environment gaps.
2. Start app in browser and Tauri if Rust toolchain is available, confirm no radio IO.
3. Implement Phase 0 from `docs/prompts/PHASE-0.md` before Phase 1.
4. Maintain `docs/ROADMAP.md` and `docs/TEST-MATRIX.md` with evidence.

## Done definition
Every acceptance condition met; tests pass; unsafe paths remain gated; live hardware claims backed by hardware evidence; attribution/attributions and installation notes updated; no blocking unknowns buried in release notes.
