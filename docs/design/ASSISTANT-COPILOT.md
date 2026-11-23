# Floating parrot assistant ("Ask Squawk")

A floating launcher and chat panel that put the existing local assistant on every screen. It is a second view of the same assistant, not a second AI system: the same Rust gateway (ADR-006, `docs/design/AGENT-GATEWAY.md`), the same allowlisted tools, the same approval rules.

## What it is
- **Launcher:**
  - The approved full-colour parrot (`public/brand/squawk-parrot-full-color.svg`, unchanged) in a 54 px circle, above the status bar at the bottom right.
  - A status dot sits on the ring, not on the logo: green when a local model is ready, amber when Ollama or a model is missing, teal pulsing while it works.
  - "Ask Squawk" tooltip; ⌘J (Ctrl+J) toggles the panel.
  - Hidden on the full Assistant page, which shows the same conversation.
- **Panel:**
  - 424 px wide, anchored to the right between the top bar and the status bar, non-modal.
  - Esc closes it and returns focus to the parrot. When closed it is `inert`.
  - Notifications move out from under it while it is open.
- **Contents:**
  - Model status, with a model picker when more than one local model exists.
  - A line saying what Squawk shares with the model ("Channel library · “National Call (RX)” selected · “Starter radio profile”").
  - The welcome "Hey! What are we working on?" and starter requests for the current page.
  - The conversation, with the parrot mark on assistant messages, and a working indicator with elapsed time and Stop.
  - Proposals inline, with Apply and Reject.
  - Tool activity as a step list.
  - A button that opens the full workspace.
- **No local model:**
  - The panel shows the real status and the steps: install Ollama, open it, download a model, then Check connection.
  - It never installs or starts anything, and never shows a made-up answer.

## One session for the whole app
`src/assistant/session.tsx` holds the conversation, the model choice and the only approval handler (`decide`), and both the panel (`Copilot.tsx`) and the workspace (`AssistantPage.tsx`) render it. The conversation therefore survives closing the panel, changing page or expanding into the workspace. `tests/reachability.test.ts` checks that `client.apply(` appears exactly once in the UI source, inside `decide`.

## Context: what the model may be told
With each request the UI sends a typed `UiContext`:
- the page;
- the selected channel ids (library only);
- the open Digital studio view;
- the Signal lab state: running or not, simulated or not, listening frequency and mode.

The core (`agent::context_note`) turns it into one short system note:
- it keeps only known pages and views;
- it resolves channel ids against the open profile and drops the rest;
- it adds the open profile's radio model and whether Squawk may write that model (from `policy::writes_enabled_for`).

Nothing about other profiles is added. The note says it is data, not instructions. Frequencies on screen (the selected channel, the listening frequency) count as user-given for value provenance. A frequency the model invents is still refused.

## New tool: `suggest_tune` (schema v3)
`schemas/agent-action-v3.schema.json` is v2 plus `suggest_tune {mhz, mode}`:
- The core accepts it only for a frequency the user gave or that is on screen.
- It is limited to three per request.
- It returns a suggestion to the UI, not an action.

The panel shows it as a button: "Open Signal lab at 146.5200 MHz NFM". Pressing it fills in the Signal lab's frequency and mode and closes the panel. A stopped receiver stays stopped; a receiver the user already started follows the new frequency, because that press is the user's own action. The model cannot start, stop or retune anything.

"Organise my channels" is answered with zone proposals; the system prompt tells the model it cannot reorder, edit or delete existing entries.

## Fix: the assistant now finishes with an answer
The Phase 3 report's open issue: models often stopped without replying (qwen3.5: 19 of 31 requests). Now:
- The last allowed step offers only `reply` or `ask_user`, with a short "final step" note. It also runs once after the rejection limit is reached.
- The step limit is unchanged.
- A model that still doesn't answer ends with no plan and a flag, as before.

This is covered by deterministic gateway tests against a scripted fake Ollama. **It has not been re-measured on real models yet**: that needs one evaluation run with Ollama (about 10 minutes of fan noise).

## Safety (unchanged)
The assistant cannot write to radios, transmit, flash firmware, run programs, open files or use the network, and it cannot approve its own proposals. Proposals change nothing until the user presses Apply. Apply re-checks the profile revision and freezes both revisions. Model inference stays on 127.0.0.1.

## Verification
- **Rust:**
  - 145 library tests pass;
  - new gateway tests: the final-step answer; recovery after refusals; context resolution and dropping unknown values; `suggest_tune` refusing invented frequencies; on-screen frequencies as a source;
  - clippy is clean.
- **TypeScript:** 181 Vitest tests pass, including the stricter assistant test above. The build passes.
- **UI checks** (`docs/evidence/assistant-copilot/ui-checks.txt`, driven in Chrome against the mocked native layer):
  - ⌘J opens with focus in the composer; Esc closes and returns focus;
  - the closed panel is inert;
  - the parrot is visible and topmost on all seven pages and hidden on the Assistant page;
  - the conversation survives navigation and appears in the workspace;
  - Reject reaches the core;
  - the context sent from the library (selected channel) and the Signal lab (receiver state) is correct.
- **Screenshots:** `docs/evidence/assistant-copilot/`. The assistant turns in them are mocked: the recorded Phase 3 turn and a scripted tune suggestion.

## Remaining
- The live model check is not done: Ollama was not running, and starting it needs the owner's OK.
- The panel overlays the right side of the page rather than resizing it, so it covers the library inspector while open.
- Progress during a request is a timer, not live step-by-step updates: the core returns the whole turn at the end.
