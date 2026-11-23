# UI redesign evidence

Screenshots of every screen before and after the workstation redesign, all at **1440 × 920** (the desktop window size), rendered by `ui-shots.mjs` with headless Chrome.

- **Native scenes** (`native-*`) mock the Tauri IPC with data that is already recorded in `docs/evidence/` (CHIRP and QDMR status, the UV-5R and GD-77 imports, the write preview, the audit log, the agent turn, the RTL-SDR discovery and a simulated SDR session). No radio, receiver or model was contacted.
- **Browser scenes** (`browser-*`) are the plain browser preview with no native shell.
- **Before** was rendered from commit `b2c1a38` (the last commit before the redesign) with the same script and data; **after** is the `ui-redesign` branch. The old UI had no dark theme, so dark shots exist only for after (`*-dark.png`).
- **Privacy:**
  - elements marked `data-private` (listening frequencies, serial port names, recording paths) are blurred;
  - the Signal lab scenes instead tune to 146.520 MHz, the generic 2 m calling frequency, and replay the recorded simulator session around it;
  - no device serial numbers appear.

| Screen | Before | After (light) | After (dark) |
|---|---|---|---|
| Overview | `before/native-overview.png` | `after/native-overview.png` | `after/native-overview-dark.png` |
| My radios | `before/native-radios.png` | `after/native-radios.png` | `after/native-radios-dark.png` |
| My radios, write plan | `before/native-radios-preview.png` | `after/native-radios-preview.png` | `after/native-radios-preview-dark.png` |
| My radios, backups | (one page before) | `after/native-radios-backups.png` | `after/native-radios-backups-dark.png` |
| Channel library | `before/native-library.png` | `after/native-library.png` | `after/native-library-dark.png` |
| Channel library, radio profile | `before/native-library-radio.png` | `after/native-library-radio.png` | `after/native-library-radio-dark.png` |
| Channel library, multi-select | (not possible before) | `after/native-library-select.png` | `after/native-library-select-dark.png` |
| Command palette | (not present before) | `after/native-palette.png` | `after/native-palette-dark.png` |
| Digital studio | `before/native-digital.png` | `after/native-digital.png` | `after/native-digital-dark.png` |
| Digital studio, GD-77 codeplug | (one page before) | `after/native-digital-codeplug.png` | `after/native-digital-codeplug-dark.png` |
| Signal lab, stopped | `before/native-signal-idle.png` | `after/native-signal-idle.png` | `after/native-signal-idle-dark.png` |
| Signal lab, simulator running | `before/native-signal-streaming.png` | `after/native-signal-streaming.png` | `after/native-signal-streaming-dark.png` |
| Assistant (local model) | `before/native-assistant.png` | `after/native-assistant.png` | `after/native-assistant-dark.png` |
| Compatibility | `before/native-compatibility.png` | `after/native-compatibility.png` | `after/native-compatibility-dark.png` |
| Settings | `before/native-settings.png` | `after/native-settings.png` | `after/native-settings-dark.png` |
| Browser preview: overview | `before/browser-overview.png` | `after/browser-overview.png` | `after/browser-overview-dark.png` |
| Browser preview: Signal lab | `before/browser-signal.png` | `after/browser-signal.png` | `after/browser-signal-dark.png` |
| Browser preview: assistant (demo parser) | `before/browser-assistant.png` | `after/browser-assistant.png` | `after/browser-assistant-dark.png` |

Re-render: start the Vite dev server on port 1420 (`npx vite --port 1420`). Copy `ui-shots.mjs` into a scratch folder outside the repository and run `npm install playwright-core` there; it is not a project dependency. Then run `node <scratch>/ui-shots.mjs <repo> <outdir> [--theme=dark] [--only=scene,scene]`. It uses the local Google Chrome. Set `SHOTS_URL` to render another server.
