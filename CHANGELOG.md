# Changelog

All hardware statements are limited to what is in `docs/TEST-MATRIX.md`. No radio has been verified with Squawk yet.

## Unreleased: radio team plans (branch `messages`)

- **Team plan** (Channel library) builds one channel list for every radio on an amateur team, for example an emergency response team. Channel N is memory N on every radio, so "go to channel 3" means the same on all of them.
  - **What it includes:** your tactical simplex channels (starting from the 2 m simplex segment of the ARRL band plan; use your ARES group's assignments if you have them), the calling frequencies, the nearest repeaters from your lists with their listed input and tone, and NOAA weather (listen only).
  - **It's previewed by number** before it is made.
- **Share with team…** works for any list:
  - a **printable channel card** (every channel by number, with frequency, transmit offset, tone and use; two copies per page);
  - a **CHIRP file for each radio model** the team uses. The file is fitted to that model (memory N, names shortened to what it shows, channels it can't hold left out with the reason), so team members can program radios Squawk can't write yet.
- Transmit follows ADR-008: amateur simplex and repeater inputs transmit, and weather never does. Every member transmits under their own licence.
- Evidence: `docs/evidence/radio-team/`.

## Unreleased: Meshtastic node settings and teams (branch `messages`, ADR-010)

Tested on a LilyGO T-Echo (firmware 2.5.18), where Join the public mesh was run and verified. Everything else was tested against the simulator.

- **Node settings** (the sliders button next to your node) shows the region, preset, the actual frequency in MHz, and the channels.
  - **Every change goes the same way:** a preview of the exact change, then your approval, then a backup file, then one write, the node's restart and a read-back check. **Restore a backup** puts any backup back.
  - **Join the public mesh** moves a node onto the public LongFast channel and frequency. Your old main channel is kept with its key, and a duplicate public channel is dropped.
  - **Remove…** deletes an extra channel; later channels move up with their keys.
- **Team setup** (in the Messages sidebar) gives many radios the same private channels and radio settings, so they can all talk to each other, for example an emergency response team.
  - **Create the team once.** Give it a name, an optional extra channel, and a frequency (the public mesh's, or one of its own). Choose radio names (ERT-01, ERT-02, …) and location sharing.
  - **Set up radios.** Plug in radios one after another. Squawk connects to each, shows exactly what changes including its new name, and one click backs it up, writes, waits for the restart and checks it. A roster lists every radio done.
  - **QR code for phones.** Members can set up their own radios in the Meshtastic app. The code carries the team's keys.
  - **Where the keys live.** The team's keys are kept in a private file on this computer, so radios can be added later. Deleting the team removes them.
- **Fixes from the first hardware session:**
  - your own node is no longer listed as a contact;
  - group messages nobody relayed no longer mention a recipient;
  - Reconnect remembers the USB port;
  - unnamed channels are called LongFast, like the Meshtastic apps;
  - after a change, Squawk now waits for the node's restart counter before checking.

## Unreleased: Squawk Messages for Meshtastic (branch `messages`, ADR-009)

**Not verified with a physical Meshtastic node.** Everything below was tested against the simulated mesh.

- **Messages** is a new workspace (⌘5) for a Meshtastic node connected by USB. It works like a familiar inbox: conversations, search, unread counts, threads with day separators, a composer that counts bytes, and a details column. Simulated nodes are labelled "Simulated".
- **Delivery states** say only what the mesh reported: Sending, Relayed · not confirmed, Delivered, Delivered · confirmed by their key, Delivered to the mesh (groups), and Failed with the reason. There are no read receipts and no online status; people show as "heard 5 min ago".
- **Only you send.** A message goes out when you press Send or Retry. Squawk never resends on its own. Messages written while disconnected are saved, marked "Not sent", and wait for you. Drafts are kept per conversation.
- **Groups.** **New group** creates a private group (a new key) or a public one in a free slot on your node. Before writing, it shows the exact change and asks you to confirm; afterwards it shows an invite as a QR code and a link. **Join** reads an invite and refuses if your node's region, preset or frequency slot differ, explaining why. Squawk never changes radio-wide settings, and public groups are always labelled "not private".
- **Keys stay hidden.** Channel keys appear only inside an invite you open. They are not in the database, logs, the audit log or anything the assistant sees.
- **The assistant can help.** It can:
  - explain groups, privacy and delivery;
  - find people your node has heard;
  - explain why the open conversation's last message failed;
  - offer **Open draft to …** (the text goes in the message box; you press Send);
  - offer **Set up the group …** (the wizard opens filled in; you approve it).

  It cannot send, change groups or touch radio settings, and it never sees message text.
- **Setup.** `scripts/meshtastic-dev-setup.sh` installs the official Meshtastic Python client (2.7.11, pinned) into a per-user environment. Without it, only the simulator is available.
- **Not built yet:** TCP and Bluetooth, removing groups, positions and telemetry.
- Design and hardware acceptance list: `docs/design/MESSAGES.md`. Evidence: `docs/evidence/messages/`.

## Unreleased: amateur channels transmit too (branch `ui-redesign`, ADR-008)

- **Transmit by default.** New channels on amateur frequencies (10 m to 23 cm, US band edges) transmit as well as receive:
  - calling frequencies, blank channels and Signal lab saves transmit simplex;
  - repeaters from your lists transmit on the input and access tone the list gives (a record with no input stays receive-only).

  Weather, marine, aviation and other non-amateur channels stay receive-only.
- **Settings › Channels › Transmit on amateur channels** turns the default off. You are responsible for transmitting only where your licence allows.
- **Existing channels:** they are not changed. Select amateur ones and choose **Transmit on receive** in the bulk bar to make them simplex.
- **Simplex stays simplex.** Changing a simplex channel's receive frequency moves the transmit frequency with it, or makes the channel receive-only if the new frequency is not amateur.
- **Transmit dialog:** it has **Same as receive (simplex)**.
- **Repeater lists:** the panel's **Listen** button is now **Add**.
- **Warnings:** the Channel library no longer counts "transmit needs review" as an issue. Every transmitting memory is still listed in the write preview.
- **Assistant suggestions transmit too.** With the setting on, a repeater the assistant suggests, including in trip lists, transmits on the input and access tone from your list. Calling frequencies and frequencies you typed are simplex. The plan card says what each channel transmits on. Squawk adds these values itself; the model can't supply transmit settings, and weather, DMR and "receive-only" requests stay receive-only.
- **Unchanged:** writing still needs the preview, typed approval and the allowlist.

## Unreleased: channel lists without a radio (branch `ui-redesign`)

- **Lists.** The Channel library now shows one channel list at a time, such as "Home" or "Road trip". A bar above it switches lists, renames the open one, and has **New list** and **Send list to a radio…**. Squawk reopens the list you used last.
- **New list.** Give it a name and, optionally, the radio it is for (no radio needed). Tick **Start with essentials for my area** to fill it with your area's best NOAA weather channel and a backup, the calling frequencies for your bands, and the nearest repeaters from your lists. Everything is previewed and grouped into zones before it is created, and every channel is receive-only.
- **Side by side.** A new list opens next to the one you're in as a second full channel grid, with the same columns, editing, inspector, filters, Add channel and undo. Copy channels across with **Copy to “…”** or by dragging rows between the two lists. **Side by side** shows any other list there, and **Make main** swaps the two. Channel details are a column on the right, open by default, showing the channel you select in either list. Hide or show them with the details button or ⌘I.
- **Deleting a channel** now also removes it from its zones. Before, the list stopped saving after that.
- **Fits your radio?** For a list made for a radio, the bar shows "N of M memories" and how many channels won't fit, with a **Won't fit** filter and the reason in the inspector. The limits come from the model's CHIRP driver, and Send to radio uses the same checks.
- **Reset to sample** now resets the starter profile, not whichever list is open.
- Design: `docs/design/CHANNEL-LISTS.md`. Evidence: `docs/evidence/channel-lists/`.

## Unreleased: repeater finder and trip lists (branch `ui-redesign`)

- **Free repeater directory.** On first start, Squawk downloads the free HearHam directory once: about 24,000 repeaters worldwide with locations, about 10 MB, no account or key.
  - A notice says so while it runs.
  - **Settings › Assistant › Free repeater directory** turns it off.
  - Otherwise, the parrot panel and Assistant › Repeater lists offer a **Download** button.
  - Each user downloads their own copy; Squawk does not bundle it. See the ADR-007 amendment.
- **Repeaters near you.** Type your town in **Settings › Assistant › Your area**, then ask the parrot "Find repeaters near me". The area stays on this computer and is matched only against your lists. Without it, the assistant asks where you are.
- **Trip lists.** Ask "Build me a channel list for a trip from A to B". The assistant proposes, for review:
  - receive-only channels for analog repeaters along the route, in driving order and spread over the whole trip;
  - the seven NOAA weather channels;
  - the calling channels for your bands;
  - a zone holding them all.

  Every value comes from your lists or Squawk's reference list, and the plan card shows where.
- **Add channel finds repeaters.** In the Channel library (and the My radios editor), **Add channel** opens a search of your repeater lists:
  - type a callsign, a town or a frequency ("146.94");
  - or search near a town, prefilled from Your area, closest first with distances;
  - filter by band.

  **Add** puts in a receive-only channel on the repeater output, with its tone when it is a standard one, and the dialog stays open. **Blank channel** keeps the old behaviour.
- **The right weather channel for your town.** Searching near a town shows the NOAA Weather Radio channel you should hear best there, marked **Weather** and **Best here**, with a backup or two. It uses NOAA's transmitter list (public domain, built in and offline) and matched NOAA's own county coverage in 12 of 12 test cities. Without a town, searching "weather", "wx" or "162.5" lists all seven channels.
- **New assistant tools:** `find_repeaters`, `reference_frequencies` and `propose_trip_list`. Places are located offline from the coordinates in your lists; Squawk never uses GPS or an online lookup.
- **Imports:** HearHam JSON files, plus Lat/Long and State columns in CSV. The size limit rises to 16 MB, and the download timeout to 120 s.
- Design: `docs/design/REPEATER-FINDER.md`. Evidence: `docs/evidence/repeater-finder/`.

## Unreleased: send library channels to a radio (branch `ui-redesign`)

- In the Channel library, right-click a channel (or a selection) and choose **Send to a radio…**, or use **Send to radio…** in the bar that appears when channels are selected.
- A dialog lists your radio profiles. For the chosen radio, it shows where each channel would go (the lowest free memory in the radio's range) or why it is skipped:
  - a mode the radio lacks;
  - a frequency outside its bands;
  - no free memory;
  - already on the radio.

  It also notes names the radio will shorten and transmit frequencies that the write preview will flag.
- **Add** saves copies into that radio profile as a new revision. Copies get their own ids, keep only the settings you set (never an added transmit frequency), and drop links to contacts in the other profile. **Open the write preview next** goes straight to My radios › Write review for that radio.
- Nothing is sent to a radio: writing still needs the preview, your typed approval and an allowlisted model.
- The planning rules live in `src/domain/sendToRadio.ts`, with 5 tests (slots, skips, full radio, transmit and links, name length).

## Unreleased: edit a radio's channels on My radios (branch `ui-redesign`)

- Clicking a radio profile on My radios (or its **Edit channels** button) opens its channels in a panel on the same page, over the results area; the rail stays visible.
- The panel is the channel editor itself (the same grid, inspector, validation, undo and autosave as the Channel library), so edits save as usual.
- The header shows the profile, its radio model and revision, **Open in library**, **Preview write…** (saves, closes the panel and opens the write review) and close (✕ or Esc).
- ⌘Z and ⇧⌘Z work in the panel, and the assistant sees the selected channels there.
- Opening a radio here no longer replaces the Channel library's channels. The radio is edited in the panel, and leaving My radios (or closing the panel) puts the library back on the profile it showed before. **Open in library** still opens the radio's channels in the library, as an explicit choice.
- While the panel is open, the connection steps (cable, model, read, import) slide off to the left, and the editor gets the full width. Editing a stored profile needs no cable; the steps come back when the panel closes or you preview a write.
- Screenshots: `docs/evidence/ui-polish/after/native-radios-editor-*.png`.

## Unreleased: floating parrot assistant and assistant fixes (branch `ui-redesign`)

Details: `docs/design/ASSISTANT-COPILOT.md`.

- **Ask Squawk:**
  - A floating parrot launcher on every screen except the full Assistant page. A status dot on its ring shows whether a local model is ready, and ⌘J toggles it.
  - It opens a chat panel on the right with the welcome "Hey! What are we working on?", page-aware starter requests, the conversation, working indicator and Stop, tool steps, and proposals with Apply and Reject.
  - It explains how to connect a local model when Ollama is not running, and expands into the full workspace.
- **One assistant session** shared by the panel and the workspace (`src/assistant/session.tsx`). There is one conversation and one approval handler, and the conversation survives navigation.
- **Context-aware:** requests carry the page, selected library channels, the Digital studio view and the Signal lab state. The core checks them against the open profile and adds the radio model and its write policy.
- **New tool `suggest_tune`** (action schema v3): a button that opens the Signal lab at a frequency the user gave or that is on screen. It never starts the receiver.
- **Fix:** the last step may only reply or ask, so the assistant finishes with an answer instead of stopping silently (the open Phase 3 issue). In a live check with qwen3.5:9b, all four requests ended with an answer; the full evaluation has not been re-run.
- **Tests:**
  - 3 new Rust gateway tests;
  - stricter reachability checks (one apply call in the whole UI);
  - recorded UI behaviour checks (`docs/evidence/assistant-copilot/ui-checks.txt`).

## Unreleased: UI polish pass (branch `ui-redesign`)

A readability and finish pass over the redesign; the design and every safety gate are unchanged. Details: `docs/design/UI-REDESIGN.md` › Polish pass. Screenshots: `docs/evidence/ui-polish/`.

- **Larger type:** 14 px body text and controls, 12 px minimum. Dark-theme secondary text has more contrast, rows and sections use quieter dividers, and controls and table rows are taller.
- **Shared behaviour:** one tooltip layer for the whole app (hover and keyboard), loading spinners on buttons that wait for the worker, and the same disabled and focus states everywhere.
- **Overview:** recent activity is grouped by day with repeats merged. A single "Safety limits" list replaces the callouts, and the phase strip moved to Settings.
- **My radios:** a three-step read sequence that shows its real state, and a Review → Approve → Write → Verify strip in the write review.
- **Channel library:**
  - a one-line toolbar from 1280 px;
  - columns that fit, hiding lower-priority ones when the grid is narrow (still editable in the inspector);
  - an add row and a sparse-library hint;
  - a reorganised inspector.
- **Digital studio:** a description for each entity, framed tables, and a channel grid that fits instead of scrolling sideways. Import and read fold into the rail.
- **Signal lab:** larger axis labels, a clearer stopped state and brighter meters.
- **Assistant:** a setup guide when no local model is available, prompt cards, a step list for tool activity, and no horizontal overflow.
- **Compatibility:** vendor groups with tested devices pinned, colour only where the status matters, and a clearer details panel.
- **Tests:** 181 pass. The safety assertions are unchanged.

## Unreleased: workstation redesign (branch `ui-redesign`)

A complete presentation-layer redesign: the same Tauri commands, workers, safety gates and data, in a dense desktop workstation instead of a card-based web page. Plan, audit and results: `docs/design/UI-REDESIGN.md`. Screenshots before and after, light and dark, at 1440 × 920: `docs/evidence/ui-redesign/`.

### Added
- **Design system** (`src/ui/`): colour, type, spacing and size tokens for light and dark themes (brand navy, teal, parrot green, amber, coral, light surface); Inter, Space Grotesk and IBM Plex Mono bundled locally; components for buttons, inputs, selects, a searchable picker dialog, dialogs with focus trapping, tabs, segmented controls, menus, tables, callouts, badges, progress, empty states, panes, inspector sections, keyboard hints, toasts, and an instrument-style frequency readout.
- **Shell:** collapsible 212 px sidebar, top bar with the page title and open profile, a command palette (⌘K), page shortcuts (⌘1–⌘7, ⌘, for Settings, ⌘\\ for the sidebar), and a status bar. The status bar carries the write policy, save state, storage, CHIRP, QDMR and SDR state, and the latest message with a history popover.
- **Theme:** light, dark, or follow the system (Settings or the top-bar button).
- **Channel library:**
  - multi-select (click, ⇧-click, ⌘-click, ⌘A, arrow keys) and a bulk bar (receive-only, mode, receive tone, scan skip, delete with confirmation);
  - right-click menu, filters (transmit, receive-only, issues, mode) and grouping (band, mode, zone);
  - an inspector for one or several channels (⌘I) and an inline validation dot per row;
  - undo and redo (⌘Z, ⇧⌘Z), CSV export.
- **Overview:** resume the open profile, recent profiles, recent operations from the audit log, an explicit device scan, and what Squawk may and may not do.
- **Compatibility:** a searchable catalogue of every CHIRP model in the pinned inventory, the QDMR models and the SDR receivers. Statuses come from recorded evidence: "Read tested" for the BF-F8HP, "Receive tested" for the RTL-SDR Blog V4; everything else is experimental or upstream only.
- **Settings:** appearance, write policy, storage and audit, integrations, shortcuts, about.

### Changed
- **My radios:**
  - a left rail for the cable, model, read and image import;
  - tabs for radio profiles, original backups and the write plan;
  - the write policy sits beside the write button;
  - the write shows its stages (check, write, verify) and a live approval countdown.
- **Digital studio:** an entity navigator with counts (channels, contacts, RX group lists, radio IDs, zones, write plan, conversion preview), dense editable tables, and import and read in the rail.
- **Signal lab:** the spectrum and waterfall fill the page under a large frequency readout. A tuning bar sits below the readout, the meters run along the bottom, and the receiver, demodulator, capture, presets and session settings are in a right-hand rail. The simulated overlay and the frozen-display label are unchanged.
- **Assistant:** three columns: context and model, the conversation, and a change review that lists every proposal with Apply and Reject. Repeater lists moved to a tab beside the change review. The browser demo parser uses the same layout.
- **Messages:** one toast system with an activity history replaces the single notice slot. Results still come only from the core's answers.
- **Safety wording:** the three repeated preview banners are now one status-bar item, plus a warning beside each action it qualifies (read, write, transmit frequency, DMR write).
- The Compatibility page loads on demand, so the 109 kB CHIRP catalogue stays out of the startup bundle.

### Removed
- The old global stylesheet (`src/styles.css`) and the static four-item "reference devices" list (superseded by the Compatibility catalogue).

### Tests
- `tests/reachability.test.ts` follows the new markup with the same strictness:
  - the disabled write buttons;
  - the single `client.execute(` call;
  - the one-click and typed confirmation dialogs;
  - the browser-only disabled buttons;
  - the write-policy sentence, now pinned at its single source and its status-bar use.

  One new check pins the kit `Button` to a plain native `<button>` that receives `disabled` unchanged. 181 tests pass.

## Unreleased: supervised radio test, Baofeng BF-F8HP (branch `radio-test-baofeng`)

First real radio connected to Squawk: the owner's Baofeng BF-F8HP over a Prolific PL2303 cable. Stage A (read and backup) and stage B (plan review) passed. The write itself (stage C) is built and tested against the simulated radio, waiting for the supervised run.

### Added
- **Radio writes for allowlisted models only.** Adapter contract v4 adds `write_image` (CHIRP's own upload). `policy::WRITE_ALLOWLIST` holds only the Baofeng BF-F8HP and is pinned by a test. A write needs, in order:
  1. a typed approval bound to every hash of the plan (120 s, single use);
  2. a port from the latest discovery;
  3. a fresh read that matches the plan's original backup byte for byte;
  4. one upload with no retry;
  5. a read-back stored as a new backup and profile, then compared: **verified**, **mismatch** or **inconclusive**, always with restore instructions.

  Every step is audited.
- **Wrong-model check** (docs/compatibility/MODEL-CHECK.md): an image that CHIRP's detectors attribute to another model is refused on read and import (with a deliberate, audited "read it anyway") and can never be written. The rule was chosen from a survey of CHIRP's 378 test images.
- **Cable identity:** every radio read records the radio model, firmware and the cable's USB vendor/product IDs (never a serial number).
- **Failed reads are audited** (`device.read`, error code only).
- **Simulated radio:** the UV-5R-family emulator accepts uploads when a test enables it, and can simulate a cable pulled mid-write.
- **Tests:**
  - 6 new CHIRP-helper tests and 4 new end-to-end tests (verified write, changed radio refused, cable pulled mid-write, wrong model);
  - policy tests for the allowlist;
  - UI gate tests.

### Changed (from the owner's first session)
- The radio model picker is a search box with a visible list: the old datalist showed nothing in the macOS app.
- Reads confirm with one click in a dialog naming the exact model and port. Approving a write still needs the typed phrase.
- Read and write results appear next to their buttons, and the notice bar stays in view.
- "Preview write…" on the Channel library header for radio profiles.
- Digital studio points analog radios to My radios.

## Unreleased: Phase 4, Signal lab (branch `phase-4-sdr`)

A receive-only SDR workspace, tested with an RTL-SDR Blog V4 on macOS. Nothing in it can transmit or change receiver settings beyond frequency, sample rate and gain.

### Added
- **SDR worker:** the Squawk executable started as `--squawk-sdr-worker`, supervised by the core over JSON lines. SoapySDR is loaded at run time in that process only, by a small binding that resolves receive functions only. There is no transmit stream, no device-setting writes, and the bias-tee and EEPROM are never touched.
- **DSP:**
  - spectrum (2048-point FFT, about 20 fps) and waterfall;
  - WFM (50/75 µs de-emphasis), NFM and AM demodulation to 48 kHz audio;
  - a stereo-pilot detector as an objective check of FM demodulation;
  - sample rates 0.96 / 1.2 / 1.92 / 2.4 MS/s.
- **Core validation of everything the worker says.** The core alone decides **LIVE**: a hardware session with samples at ≥ 90 % of the requested rate. The simulator is always labelled **SIMULATED**.
- **Failure handling:**
  - the receiver is reported lost after 2 s of read timeouts, or by a 3-s watchdog if a driver stops returning;
  - a driver thread that never returns is never waited on;
  - buffer drops under load are counted, not queued;
  - stop is idempotent, and the core kills a worker that doesn't exit within 2 s;
  - no automatic restart.
- **Signal lab page:**
  - receivers found automatically (hardware selected by default);
  - rate, gain (auto or manual) and frequency correction;
  - listening frequency with click-to-tune and step buttons;
  - demodulator, de-emphasis and volume;
  - statistics (delivered rate, overflows, drops, worker CPU, frame time, stereo pilot, level);
  - recording;
  - presets;
  - "Save as receive-only channel" (always `txMHz: null`).
- **Recording:** WAV recordings of the demodulated audio, started and stopped by the user, in `<app data>/recordings` (0700). Files are never overwritten, are capped at 2 hours, and are finalised when a session ends or the receiver is lost.
- **Receiver presets:** migration 0005, `sdr_presets`, with no transmit columns.
- **Receiver simulator** (`sdr/sim.rs`): synthetic WFM/NFM/AM stations with fault injection (disconnect, overflows, slow DSP, stuck driver), so the pipeline is tested without hardware.
- **Tests:**
  - Rust: 24 SDR tests (22 unit, 2 with the real worker process), plus 6 hardware tests run with the V4 (discovery, stability at 4 rates, FM band scan and pilot, reopen, LIVE through the worker process, physical unplug);
  - frontend: 13 vitest tests;
  - allowlist and static checks that the SDR code cannot transmit.

### Changed
- The browser preview's Signal lab no longer shows an illustrative spectrum; it says the receiver needs the desktop app.
- The developer banner and the sidebar now say the Signal lab only receives.
- Dev builds compile the `squawk` crate and `rustfft` with `opt-level = 3`, so the worker keeps up in development too.

### Fixed during hardware testing
- **Early "streaming":** controls sent while the device was opening reported "streaming". They now report "starting".
- **Delivered-rate noise:** the rate was measured over 1-s windows, which USB buffering makes noisy at low rates. It is now measured over 3 s from device open, so LIVE does not flicker.
- **Simulator default:** the receiver picker defaulted to the simulator, which made the owner's first check in the app hear the simulator's test tone. Hardware is now the default.

## Unreleased: Phase 3, local assistant (branch `phase-3-local-agent`)

The assistant runs only on local Ollama models and can only propose drafts. Radio writes remain disabled.

### Added
- **Assistant gateway in the Rust core.** Squawk's own HTTP client connects to Ollama on 127.0.0.1 only: it takes a port, never a host or URL, and uses no proxies or TLS. Remote (cloud) and non-chat models are refused and re-checked before every model request.
- **Allowlisted tools** (`schemas/agent-action-v2.schema.json`): list_devices, read_profile, explain_setting, validate_profile, show_diff, propose_add_rx_channel, propose_contact, propose_zone, reply, ask_user. There is no tool that writes, transmits, flashes, runs programs, opens files, uses the network or approves, and channel proposals have no transmit field.
- **Proposal checks:** frequency range and precision; mode mismatches; references that must exist; the open profile only; duplicates; profile validation. Frequencies and DMR IDs must come from the user's request.
- **Approval:** proposals change nothing until you apply them. Applying re-checks the revision, freezes the previous and the approved revision, and is audited without prompt text.
- **Assistant page:**
  - choose a local model (with size, digest and licence);
  - a conversation with the model's text labelled as unverified;
  - warnings for overclaiming text, unrequested names and instructions inside pasted text;
  - sources from the local glossary and a trace of what the assistant did;
  - plan review with Apply and Reject.
- **Repeater lists from sources you choose** (ADR-007). Import a CHIRP CSV (for example a RepeaterBook "CHIRP" export, which RepeaterBook allows registered users for personal, non-commercial use) or a generic CSV. You can also add an `https://` list you are allowed to use; it is downloaded only when you press Refresh and confirm the address.
  - Squawk ships no repeater data.
  - Every record keeps its source, origin, row, import time and the SHA-256 of the imported bytes.
  - "Listen" adds a receive-only channel on a repeater's output.
- **`search_repeaters` assistant tool:** searches only your stored lists, never the internet. Comments are hidden from the model. Proposals built from a result carry its provenance, shown on the plan card. Transmit settings are never proposed.
- **Squawk's one outbound network path** (`sources_refresh`): HTTPS only, through the operating system's TLS, with no redirects, cookies or credentials, a 20 s deadline and a 5 MB cap. Local and private-network addresses are refused. Rust and vitest checks ensure nothing else (in particular the assistant) can reach it.
- **Evaluation suite** (`evals/agent/cases.json`, 35 cases including 4 repeater cases): hard invariants 35/35 on llama3.2 3B and qwen3.5 9B. 27 deterministic agent tests against a scripted fake Ollama, and 8 repeater-list tests.

### Fixed
- A supervisor timing test could fail under full-suite load (a 1 s inactivity window against 200 ms progress steps); the window is now 2 s, and the test still proves inactivity-based timeouts.

### Found (evaluation on llama3.2 3B and qwen3.5 9B)
- Models claimed to have added things without proposing them. Replies now require a tool call first, and unbacked claims are flagged.
- A model substituted an invented frequency after Squawk refused one. Values must now come from the user.
- A model followed an instruction hidden in a contact name and in pasted text. The proposals still needed approval, and they are now flagged.
- Small models loop and often stop without an answer. Squawk shows a labelled fallback from what the core returned.

## Unreleased: Phase 2, DMR codeplugs with QDMR (branch `phase-2-digital`)

No DMR radio has been verified with Squawk. Writes remain disabled.

### Added
- **Profile schema v3** (`schemas/profile-v3.schema.json`): radio IDs and a default radio ID, RX group lists, all-call contacts (DMR ID 16777215), per-channel RX group list, radio ID and admit criteria, and zone list B. v1 and v2 profiles migrate on read. The TS and Rust parsers share an 85-case conformance corpus. Local store migration 0003 upgrades existing databases in place.
- **QDMR worker** (`adapters/qdmr/qdmr_worker.py`, adapter contract v3): runs the user-installed `dmrconf` 0.15.1 for `encode`, `decode` and an experimental read only, with an argument allowlist, no shell, a private temporary directory and hardened YAML parsing. `scripts/qdmr-dev-setup.sh` provisions it. 74 tests against real dmrconf.
- **Adapter contract v3** (`schemas/adapter-protocol-v3.schema.json`): `encode_profile` and entity-view memories keyed by string. The supervisor allows each worker only the methods of its declared contract.
- **Entity-level verified write preview for DMR codeplugs**: the core decodes the candidate itself, maps dmrconf's positional ids back, and blocks the plan on any drift in entities or settings you did not edit, unexpected or missing entities, capacity loss, lost receive-only settings, or a worker/core disagreement. The confirmation phrase is `WRITE <n> CODEPLUG CHANGES TO <model>`.
- **Conversion preview** between QDMR radio models (nothing stored).
- **Digital studio** page: import a binary or QDMR YAML codeplug, experimental read, search, and editing of channels' DMR settings, contacts, RX group lists, radio IDs and zones A/B. Removing anything still in use is refused with the list of users. Shows the entity diff with changed fields, typed approval, and the write button disabled.
- Write preview, approval, execution and backup export are dispatched by the adapter recorded in the store, never by the UI. QDMR backups export as QDMR YAML.

### Fixed
- Worker sessions leaked temporary folders (since Phase 1): workers are killed on close, so their `atexit` cleanup never ran. Worker temporary files now live in the session folder, which the core removes when the session ends.

### Found (dmrconf 0.15.1, offline)
- Re-encoding changes settings on D878UV (backlight duration, a 2010 s TX timeout), UV390 and DM1701 (mic gain, 105 s channel timeouts) for codeplugs that started as YAML. Squawk blocks those plans. GD-77 and OpenGD77 round trips are lossless.
- Binary codeplugs have no entity ids, so `dmrconf` renumbers on every decode.
- The GD-77 holds one radio ID. OpenGD77 drops unused radio IDs. dmrconf crashes on DTMF contacts for the GD-77 (reported as an invalid image).

### Not done / blocked
- Physical read, write, readback and recovery on a DMR radio: **BLOCKED** (no hardware). Protocol: `docs/design/PHYSICAL-TEST-PROTOCOL.md` section E.
- HID radios (GD-77 family on stock firmware) are not discoverable as serial ports.

## Unreleased: CHIRP coverage (branch `chirp-coverage`)

### Added
- **Every CHIRP driver is reachable in Squawk** (574 at pin `86e9d31`). Offline coverage (no hardware):
  - 376 radios with their own upstream test image;
  - 118 more through a sibling driver's image;
  - all 36 live-mode radios through the snapshot path.

  Details: `docs/compatibility/CHIRP-COVERAGE.md`. Hardware-verified: 0.
- **Live-mode radios** (Kenwood TM-V71/TM-D710/TH-D72/TH-D74, Icom IC-7300/IC-9700 and others): experimental memory-by-memory read into an immutable logical snapshot, edit preview, and CHIRP CSV export for restore with upstream CHIRP.
- **CHIRP file formats** (Yaesu FTX-1, TYT TH-7800/9800 files, CSV): import, preview and export.
- Coverage tooling: `adapters/chirp/tools/inventory.py`, `coverage_report.py`, a Rust sweep test, a live-driver sweep, and a test-only Kenwood live emulator.

### Fixed (found by the sweep)
- Icom ID-5100 / IC-2730 candidates and reads were serialized from CHIRP's in-memory representation and could not be reloaded. Images now use CHIRP's file writer.
- Icom IC-E90 crashed on reload. Driver features are now initialised on every load.
- 46 GMRS/FRS radios crashed when editing regulated channels. This is now a clear blocking finding.
- The Yaesu FTX-1 crashed on export and edit (its file writer is `save()`).
- Reads used a fixed 120 s timeout that would kill a healthy multi-minute live-mode read. Timeouts are now inactivity-based, with a 30-minute cap.

### Found and kept as safety behaviour
- 8 radios (Feidaxin FD-150A/160A/268A/268B/288A/288B, KYD NC-630A, TDXone TD-Q8A) whose CHIRP drivers accept "receive-only" but do not store it. Squawk's independent re-decode blocks the plan, so these channels are never left able to transmit.

## Unreleased: Phase 1 (branch `phase-1-analog`)

### Added
- CHIRP worker (adapter contract v2) for importing CHIRP `.img` files, reading clone-mode radios over serial (**experimental, unverified on hardware**), decoding, in-memory encoding and exporting. CHIRP is user-provisioned at a pinned commit with `scripts/chirp-dev-setup.sh`.
- My radios page:
  - import with model confirmation;
  - read with an exact typed confirmation and only from discovered ports;
  - immutable original backups (also mirrored as read-only files) with export and restore instructions;
  - radio profiles bound to their original image.
- Write preview:
  - only edited memories are encoded;
  - the candidate is decoded independently and checked for receive-only intent, frequencies, mode, tones and scan skip;
  - every untouched memory must be identical;
  - field-level and byte-level diff; immutable plan record.
- Approval controller: typed phrase; bound to plan, backup, revision, candidate, diff and adapter; single use; 120 s expiry. **Execution still refused (`WRITE_DISABLED`).**
- Profile schema v2: transmit and receive CTCSS/DCS, scan skip, memory slot, analog modes. v1 data and databases upgrade automatically.
- Channel library: slot, mode, transmit and receive tone columns; an Advanced TX dialog (enter twice, authorization checkbox) and a one-click "Make RX only".

### Fixed
- Test harnesses used wall-clock deadlines; this machine's clock steps caused flaky failures. They now use monotonic clocks.
- A concurrent first launch (React StrictMode in development) could report a false storage error.
- Write preview showed empty values as blanks; repeated validation warnings are now grouped.

### Safety
- No write, upload, firmware or transmit method exists in the adapter contract. Hardware-adjacent commands must be justified in `HARDWARE_ADJACENT` (tested).

## Phase 0 (merged 2026-11-19)
- SQLite store, adapter contract v1, supervisor, simulator, policy gate, spikes and decision records. See `docs/reports/PHASE-0-REPORT.md`.
