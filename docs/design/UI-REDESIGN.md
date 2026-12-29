# Squawk workstation redesign (2026-11-22)

Branch `ui-redesign`, from `radio-test-baofeng` (which has the latest working screens: the searchable model picker, one-click reads, the write flow). The real integrations stay as they are: Tauri commands, CHIRP/QDMR workers, the SDR worker and the Ollama gateway. Only the presentation and workflow layers change.

## Audit of the current UI

Screenshots: `docs/evidence/ui-redesign/before/` (1440 × 920, the desktop window size; native shell with mocked IPC fed by recorded or public data, plus the browser preview).

| Finding | Where |
|---|---|
| Three overlapping "preview / safety" messages on every page (top-bar "SAFE DEMO" pill, page-wide developer banner, sidebar footer card), plus page-level "Writes disabled" pills. The same warning repeated everywhere stops being read. | App shell |
| Marketing hero ("Everything radio. One workspace.") and four decorative stat cards; a roadmap card on the home screen | Overview |
| Channel rows about 60 px tall; every cell is a raw browser select or input; no selection, filtering, bulk editing, inspector or undo; validation findings sit below the table | Channel library |
| Two large empty "import" and "read" cards before any content; model choice is a raw list control | My radios, Digital studio |
| One notice slot at the top of the page carries every message (success, error, hint). When scrolled, it covers content or is out of view. | Everywhere |
| Pages built from identical rounded cards with the same shadow; all-caps tracked eyebrow labels above every heading | Everywhere |
| Settings mixes the roadmap, integrations and storage status | Settings |
| No dark mode, no keyboard shortcuts, no command palette, no persistent status (devices, operations, storage) | Shell |

## Functionality that must survive (inventory)

- **Profiles:** load, auto-save with revision conflicts, snapshot (frozen revision), export JSON, reset starter sample; open a stored radio profile; validation findings.
- **Channel library:**
  - inline edit of name, receive frequency, mode, TX/RX tones (CTCSS, DCS kept);
  - make RX-only; transmit-frequency dialog (`TxDialog`, review flag);
  - add receive-only channel; preview write for radio-bound profiles.
- **My radios (CHIRP):**
  - status; import a `.img` (identify, choose model, wrong-model override);
  - find serial ports, one-click read with the progress, cancel and read-result line, "read it anyway";
  - backups with export and restore instructions;
  - radio profiles (edit, preview write); write preview diff and findings;
  - typed approval; write (allowlisted models only) with checklist, staged progress and result.
- **Digital studio (QDMR):**
  - status, import codeplug, find ports, read;
  - entity editors (radio IDs, contacts, RX group lists, channels' DMR fields, zones) with search;
  - preview with entity diff, typed approval, conversion preview to another model.
- **Signal lab:**
  - device discovery and auto-select; sample rate, gain, ppm;
  - listen frequency, steps, tune, click-to-tune; demodulator and de-emphasis; volume and mute;
  - start/stop, LIVE / SIMULATED / NOT LIVE / LOST badges; spectrum and waterfall; metrics;
  - record, presets, save as receive-only channel, frozen display after stop.
- **Assistant:**
  - Ollama status, model choice and details, licence;
  - conversation, trace, sources, warnings, plan card with Apply and Reject, reset;
  - repeater sources panel (import, add web, refresh, remove, search, listen);
  - browser demo parser.
- **Compatibility:** reference list with search; the honest "not tested" status.
- **Settings:** storage and audit status, snapshots, reset, integrations, native status.
- **Safety copy and tests:** the receive-only notice; write limits; DMR writes disabled; experimental reads; the assistant's limits. `tests/reachability.test.ts` and `tests/sdr-ui.test.ts` check these in the source.

## Design system

**Subject:** a radio operator's bench. The interface should read like the faceplate of good test equipment: calm dark chrome, precise readouts, colour only where it means something.

| Token | Light | Dark | Use |
|---|---|---|---|
| Navy `#0B1F2A` | sidebar, status bar, text | app background | brand chrome |
| Teal `#00B3B8` | primary action, focus, selection | same, slightly brighter | the only "go" colour |
| Parrot green `#22C55E` | verified, live, OK | same | state only |
| Amber `#FBBF24` | review, simulated, draft | same | state only |
| Coral `#FF5A3C` | error, refusal, transmit | same | state only |
| Surface `#FAFAF7` | panels | `#0F2533` | work surfaces |

Neutrals are navy-tinted greys, not pure grey.

**Type:**
- **Inter 13 px** for the interface: 12 px secondary, 11 px minimum, never all caps for labels.
- **Space Grotesk** for page titles (18 px) and section headings (14 px).
- **IBM Plex Mono** for every frequency, ID, hash and port.

Frequencies get the one bold treatment: an instrument-style readout with the MHz, kHz and Hz digit groups separated and the significant digits brighter. This is the element people remember.

**Spacing:** a 4 px scale (4, 8, 12, 16, 24, 32). Control heights 28 px (dense: tables, toolbars) and 32 px (forms); 36 px only for the single primary action in a dialog. Radius 6 px on controls and 8 px on panes. Panes are separated by 1 px borders, not shadows; shadows only for floating layers (menus, dialogs, toasts).

**Shell:**

```text
┌────────────┬──────────────────────────────────────────────┬───────────┐
│ ▣ Squawk   │ Channel library · Field kit   [⌘K Search]  … │           │
│            ├──────────────────────────────────────────────┤ Inspector │
│ Workspace  │                                              │ (toggle   │
│  Overview  │              work area                       │  ⌘I)      │
│  My radios │   (grid, editors, spectrum…)                 │           │
│  Channels  │                                              │           │
│  Digital   │                                              │           │
│ Tools      │                                              │           │
│  Signal lab│                                              │           │
│  Assistant │                                              │           │
│  Compat.   │                                              │           │
│            │                                              │           │
│  Settings  │                                              │           │
├────────────┴──────────────────────────────────────────────┴───────────┤
│ ● Writes: tested models only │ CHIRP ready │ QDMR ready │ SDR idle │ …│
└───────────────────────────────────────────────────────────────────────┘
```

- **Sidebar:** 212 px, collapsible to icons.
- **Top bar:** 44 px. Page title, the open profile, the command palette (⌘K), page actions.
- **Status bar:** 26 px. The single app-wide safety and status line (write policy, workers, storage, the last operation). It replaces the three banners.
- **Toasts:** for results, with history in the status bar's activity menu.
- **Contextual warnings:** placed next to the actions they qualify (read, write, transmit field).

**Shortcuts:**
- ⌘K: command palette (go to any page, theme, snapshot, export, find serial ports);
- ⌘1–⌘7: pages;
- ⌘I: inspector;
- ⌘Z / ⇧⌘Z: undo and redo in the library;
- ↑ / ↓ and Enter: table navigation;
- ⌘A: select all channels.

## Screens

- **Overview.**
  - Devices strip: serial ports, SDR receivers, worker status.
  - Recent profiles with resume; import or read entry points.
  - Recent operations (the audit log in the native app, session activity in the browser preview).
  - Project status.
  - No hero, no decorative counters.
- **My radios.**
  - Left: the connection column (port list with USB IDs and permission, a model combobox dialog, a Read button with inline progress and result).
  - Centre: tabs for Profiles, Backups and Write plan.
  - The write-plan tab carries the diff, findings, approval and the write with its checklist.
  - The write policy sits beside the write button.
- **Channel library** (flagship).
  - Toolbar: search, mode and TX filters, add channel, bulk actions, import and export, undo and redo.
  - Grid: dense 30 px rows; checkbox selection; keyboard navigation; frequency readouts; columns for name, receive, offset or TX, mode, tones, power or slot, source.
  - Right inspector for the focused channel, holding every field.
  - Validation shown inline per row and in a footer summary.
  - Revision and save state shown in the top bar.
- **Digital studio.**
  - Left entity navigator (Radio IDs, Contacts, RX group lists, Channels, Zones), each with a count.
  - The selected table is in the centre, with an inspector.
  - Codeplug and backup actions sit in a header strip.
  - Import and read live in a compact source panel with the same model dialog.
- **Signal lab.**
  - The spectrum and waterfall fill the page.
  - A compact receiver rail: device, rate, gain, correction, frequency readout, demodulator, volume, start.
  - Metrics in a thin strip; presets and recordings in a collapsible side panel.
  - A purposeful empty state when stopped; never fake signals.
- **Assistant.**
  - Three columns: context (profile, model, sources), conversation (with structured tool steps), proposal (diff, validation, Apply and Reject).
- **Compatibility.**
  - A searchable catalogue: all CHIRP models from the inventory, the QDMR models, and the SDR receivers.
  - Status column: upstream driver, experimental in Squawk, Squawk-verified (from recorded physical tests only), unsupported.
- **Settings.**
  - Appearance (theme), storage and audit, workers and integrations, write policy, about.

## Rules kept

- No fabricated devices or signals; the browser preview says what it cannot do.
- Every safety statement survives, moved next to its action.
- The source checks in `tests/reachability.test.ts` and `tests/sdr-ui.test.ts` are updated only to the new markup, never loosened.
- Success is shown only from the core's answer.

## Results (2026-11-22)

Screenshots: `docs/evidence/ui-redesign/` (index in its README). Before and after use the same window size, mock data and privacy blur.

### What changed, by layer

- **Tokens and primitives (`src/ui/theme.css`, `src/ui/kit.tsx`):**
  - light and dark token sets;
  - three bundled typefaces;
  - about 30 components, all keyboard-operable:
    - dialogs trap focus, close on Esc and restore focus;
    - tabs use arrow keys;
    - pickers support type-to-filter, ↑/↓ and Enter;
    - resizers move with the arrow keys.
- **Shell (`src/shell/Shell.tsx`):**
  - sidebar, collapsible with ⌘\;
  - top bar with the command palette (⌘K);
  - status bar with the write policy, save state, storage, CHIRP, QDMR and SDR state, and an activity history;
  - toasts.
- **Pages:**
  - **Overview, Compatibility, Settings:** new.
  - **Channel library:** new data grid and inspector.
  - **My radios, Digital studio, Signal lab, Assistant, repeater lists:** rebuilt on the kit. Their data flow, IPC calls and safety gates are unchanged.
- **Panes:**
  - The rails in My radios, Digital studio and the Signal lab and the library inspector resize by drag, by arrow keys on the focused divider, or by double-click to reset. Widths are remembered per viewer.
  - The library inspector toggles with ⌘I; the sidebar collapses to icons.

### Tests and checks

- `npm run check` (TypeScript): clean.
- `npx vitest run`: **181 passed**. That is 180 before plus one new check: the kit `Button` must pass `disabled` to a native `<button>` unchanged.
- `npm run build`: passes. The main bundle is 460 kB (139 kB gzip); the Compatibility page and its catalogue load on demand (92 kB).
- **Rust:** untouched by this branch. Its tests were not rerun for the redesign.
- **Changed safety assertions:** the ones in `tests/reachability.test.ts` were rewritten for the new markup and are no weaker:
  - the disabled write buttons are matched with their exact labels and titles;
  - the enabled write button keeps its full disabled condition (receipt, port, busy, approval age);
  - there is still exactly one `client.execute(` call;
  - the dialog modes are counted;
  - the browser-only buttons stay disabled;
  - the policy sentence is pinned at its single definition and at its status-bar use.
- **Contrast** (WCAG 2.1 AA, 4.5:1 for text):
  - primary text and secondary text pass on every surface in both themes;
  - faint text, teal text and the state colours (green, amber, coral) were darkened in the light theme to pass;
  - primary buttons are 5.2:1 (light) and 7.5:1 (dark).

### Regressions and deliberate behaviour changes

- My radios no longer shows the static four-item "reference devices" list. The Compatibility page shows the real catalogue with evidence-based statuses instead.
- The library's "Add receive-only channel" button is now "Add channel". It still only adds receive-only channels; the tooltip and the toast say so.
- After a successful read or import, My radios switches to the Radio profiles tab. Choosing "Preview write" switches to the Write plan tab.
- In the assistant, proposals appear in the change review column, not inside the conversation. The conversation links to them.
- Signal lab presets show name and frequency; the mode, rate and gain moved to the preset's tooltip.
- Toast timing:
  - informational toasts disappear after 5 seconds and stay in the status-bar history;
  - error toasts stay until dismissed, as the old sticky notice did.

### Remaining issues

- **Not yet checked in the real macOS app** (`npm run tauri dev`, WKWebView). All screenshots are Chrome with mocked IPC. WebKit renders range inputs, native selects and font smoothing differently. The datalist failure on 2026-11-22 showed that this matters, so the next session should run the app once before merging.
- **No automated accessibility scan.** axe-core is not a dependency. Focus order, labels and dialog behaviour were checked by hand; screen-reader testing has not been done.
- **The grid renders every row.** That is fine for radio-sized profiles (up to about 1,000 channels); a large DMR codeplug may need virtualisation.
- **Columns are fixed.** Library columns cannot yet be resized, reordered or hidden.
- **The spectrum and waterfall draw into fixed bitmaps** (1024 × 150 and 1024 × 220) scaled to the pane. Line weight varies with window size; a device-pixel-ratio-aware canvas would be sharper.
- **The assistant columns have fixed widths** (280, flexible, 380 px) and do not resize.

## Polish pass (2026-11-22)

A production polish of the redesign, not a new concept. Screenshots: `docs/evidence/ui-polish/` (before and after; 1280, 1440, 1728 and 1920 px wide).

### Readability
- **Type scale one step up:**
  - body text and controls 13 → 14 px;
  - secondary text 12 → 13 px;
  - the floor (badges, counts, captions) 11 → 12 px;
  - the Signal lab readout 34 → 40 px.
- **Token names describe roles** (`--fs-xs … --fs-3xl`) instead of pixel values.
- **Sizes:**
  - controls 34 px (compact 30 px);
  - table rows 38 px;
  - top bar and page toolbars 48 px;
  - sidebar 220 px.
- **Dark-theme contrast:** secondary text is 8.3–10.9:1 and faint text 5.9–7.7:1, depending on the surface (both were lower before). Light secondary text is 6.3:1.
- **Dividers:** a quieter `--divider` token for rows and sections; pane borders keep `--border`.

### System
- **One tooltip layer** for every `title`. It appears after 450 ms on hover or at once on keyboard focus, stays inside the window, and restores the native title afterwards.
- **Buttons** take `loading` (spinner plus `aria-busy`). Scan, find ports, read, import and check-again use it.
- **Disabled state:** the same opacity and `not-allowed` cursor everywhere.
- **Focus ring:** a 2 px teal ring with a 2 px offset.
- **Table selects** show their chevron only on the row you're in.
- **Selected rows** carry a 3 px teal edge.
- **Empty states** wrap their actions.

### Screens
- **Overview:**
  - Recent activity groups by day, merges repeated entries (×2) and says who acted (you, Squawk, assistant).
  - The three policy callouts became one "Safety limits" list.
  - Other profiles are whole-row buttons.
  - The project phase strip moved to Settings › About.
  - The page width is capped at 1520 px.
- **My radios:**
  - The rail is a three-step sequence: connect the cable, choose the model, read and back up. Each step shows done or current from real state, and a single detected port is preselected (the read still names it in the confirmation).
  - Import is the alternative path.
  - The write review shows Review → Approve → Write → Verify from the plan's actual state; unsupported models show one "not enabled" step.
  - A next-step hint sits under the profiles.
- **Channel library:**
  - Grouping and export moved into compact menus, snapshot became an icon, and labels hide below 1366 px. The toolbar fits on one line from 1280 px.
  - Columns size to their content with minimum widths.
  - When the grid itself is narrow (container queries), Source hides first, then TX tone and Skip; all three stay editable in the inspector.
  - An "Add a receive-only channel" row ends the grid. A sparse-library hint (fewer than 12 channels) offers Read or import, Ask the assistant and Add.
  - Inspector order: Channel, Frequencies, Mode, Details (read-only facts as text, not disabled inputs). The multi-selection inspector shows the real receive range, modes and transmit count.
- **Digital studio:**
  - Each entity has a one-line explanation, a count and a framed table.
  - Empty entities invite the first entry.
  - The channel grid fits from 1280 px, with offset badges and an icon to make a channel receive-only.
  - Import and read fold into the rail, open when there's no codeplug yet.
- **Signal lab:**
  - The axis labels are larger, with MHz on the centre tick, and hidden until the receiver has run.
  - The stopped state names the selected receiver and repeats that Squawk only receives.
  - The meters are brighter.
- **Assistant:**
  - When no model is usable, the conversation shows the real setup state and steps (install Ollama, open it, pull a model, check again). Nothing is installed or started.
  - With models but none chosen, it offers them as one-click choices.
  - Suggested prompts are cards.
  - Tool activity is a step list.
  - The proposal header is shorter.
  - Long text wraps, so the panel no longer overflows sideways.
- **Compatibility:**
  - Rows are grouped by vendor under sticky headers, with hardware-tested devices pinned first.
  - Only "tested" and "no radio path" get colour; "Experimental", nearly every row, is plain text.
  - The search is wider, and the type filter shows counts.
  - The details panel shows a status block coloured by its meaning and a legend; it is resizable.
  - The "Upstream driver" column hides when the grid is narrow.
- **Sidebar:** "Squawk assistant" is now "Assistant" so it fits on one line; the page title is unchanged.

### Checks
- `npm run check` is clean, `npx vitest run` passes 181 tests, and `npm run build` passes.
- Safety tests are unchanged: the write gates, button labels, dialog modes and policy text are all still matched.
- The automated layout scan reports no overflow at 1280 × 800 (all screens), 1440 × 900 (all screens, both themes), and 1728 × 1117 and 1920 × 1200 (key screens).
- The screenshots were inspected at full size.

### Remaining usability defects
- Checked in Chrome with mocked IPC; the user's running desktop app picked up the changes live, but nobody has walked through it in WebKit yet. Container queries need Safari 16 or later, which current macOS has.
- WebKit may not send pointer events to disabled buttons, so a disabled button's tooltip may not appear there. Every disabled write button also has visible text explaining why.
- On narrow grids, the library hides TX tone and Skip and Compatibility hides Upstream driver. Everything stays reachable in the inspector, but there's no column picker yet.
- The DMR channel grid needs 760 px. Widening the Digital studio rail at 1280 px makes the grid scroll sideways inside its frame.
- Toasts (5 s) can briefly cover the bottom-right corner, such as the library footer or the assistant's Send button.
- The earlier remaining issues still apply: no virtualised grid, fixed-bitmap spectrum, fixed assistant columns, and no automated screen-reader audit.
