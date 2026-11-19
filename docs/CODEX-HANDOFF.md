# Copy/paste this into Codex after opening the Squawk starter folder

You are working on **Squawk**, a local-first free GPLv3 radio platform. Carefully read `AGENTS.md`, `docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/SAFETY.md`, `docs/ROADMAP.md`, and the **current** milestone brief. The user wants *all Phases 0–5 ultimately built*, but this repository is currently an interactive demo with no hardware adapters. Preserve the approved parrot identity in `public/brand/`. Do not rewrite the app or remove explicit safety labels.

**First task**: work on Phase 0, using `docs/prompts/PHASE-0.md` and its acceptance criteria. Validate the baseline with `npm install`, `npm run check`, `npm run test`, `npm run build`; fix defects in scope. Inspect which upstream integration modes are practical (CHIRP `chirpc`, QDMR `dmrconf`, SDR++ control/SoapySDR, Ollama) but never assume integration works without actual test. Do not clone third-party source into the repo without checking license/compliance and necessity.

Work in a feature branch. Provide short milestones with: exact files changed, commands run and outputs, screenshots, hard evidence for any hardware support claim, acceptance checklist, open issues and recommended next phase. If hardware is not supplied, implement verified test fixtures and simulators and explicitly flag physical acceptance gates as blocked—not passed.

After completing Phase 0 with a user-reviewed report, advance sequentially through Phase 1, Phase 2, Phase 3, Phase 4, Phase 5 using the corresponding files in `docs/prompts/`.
