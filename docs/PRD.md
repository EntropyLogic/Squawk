# Squawk — Product Requirements Document v0.1

**Status:** intended final scope, not implementation status. **Business model:** free, open source, no paywall/remote AI account required. **Platforms:** macOS (Apple Silicon first), Windows, Linux. **Audience:** amateur radio operators, new owners, portable/event operators, digital radio enthusiasts, SDR listeners, open-source driver developers.

## North star
One coherent local workspace to manage radio devices, analog memories, digital DMR codeplugs, receive-only SDR sessions, repeaters, and safe AI-assisted configuration.

## Personas and jobs
1. **Beginner:** identify a supported radio, safely back it up, load receive-only channels and understand settings without a vendor-specific CPS.
2. **Analog ham:** curate a portable library of channels, import compatible datasets, create target-device profiles and keep backups/version history.
3. **DMR operator:** manage contacts, talkgroups, zones, time slots, color codes, roaming/APRS attributes where supported, export/encode model-specific codeplugs.
4. **SDR listener:** select device, inspect live spectrum and waterfall, listen/record legally, save frequencies to the central library.
5. **Power user:** describe a desired change to a local AI model, inspect the exact diff, approve only valid edits, and re-use profiles across devices.
6. **Community contributor:** create/test device adapters, submit reproducible compatibility evidence, maintain documentation.

## Product modules
- **Dashboard & device inventory:** discover connected radios, show exact model, firmware/cable, per-model support state, local project history.
- **Channel library:** deduplicated memory records, aliases, receive frequency, explicit TX (or null), modes, tones, channels groups, tagging, import/export and change history.
- **Analog programmer:** CHIRP-compatible driver adapter, model matching, safe download, radio image backup, edit/mapping, deterministic validation, approved upload, readback compare.
- **Digital studio:** QDMR/dmrconf adapter, contact lists, groups, zones, per-radio capacities; DMR read/import, diff, encode/decode and approved upload; extensible to additional open digital modes only with real backend support.
- **Signal Lab:** SDR++ integration proof, optionally SoapySDR receiver backend, FFT/waterfall, demodulator/recording modules, saved presets, receive-only default. Spectrum data must be accurately labeled real vs simulated.
- **Local assistant:** Ollama selectable installed model, chat history local, retrieval from approved local help and device caps, allowlisted typed read/draft/validate tools, explicit approvals for local changes and any later hardware write; no unrestricted shell.
- **Compatibility lab:** reproducible test evidence, contribution instructions, model/firmware/cable/OS matrix, adapter registry, request queue.
- **Repeater explorer (future optional):** only licensed/approved API data; show provenance, date and regional uncertainty. Never invent local repeater availability.
- **Optional future modules:** APRS/packet listening, satellite tools, logging, transceiver CAT, M17, other digital modes, only with vetted integration paths.

## Nonfunctional requirements
- Zero cloud required for core operations. Local storage and device IO only by user intent.
- Transparent state labels: demo, mocked, experimental, supported upstream, Squawk verified, unsupported.
- Safe device IO: backup/diff/approval/recovery, timeouts, cancellation rules, stable interfaces, isolated worker failures.
- Response: ordinary UI edits responsive; long worker tasks report progress; SDR processing off main thread.
- Accessibility: keyboard navigation, focus rings, labels, high contrast, screen-reader status.
- Logging: explicit opt-in diagnostics; redact callsigns, contact lists, paths and serial numbers by default.
- Never promise capability without actual hardware/OS testing.

## Success criteria (outcomes, not vanity counts)
1. A novice safely backs up and programs a tested analog radio without modifying unintended channels.
2. A supported DMR radio round-trips a tested codeplug with preserved contacts, zones and settings.
3. The assistant produces a correct proposed diff and cannot bypass approval or typed validation.
4. SDR listening is real and stable on tested receiver+OS combinations.
5. Community can reproduce adapter test outcomes and submit changes.

## Exclusions for initial public release
Autonomous RF TX, unapproved firmware flashing, closed/vendor proprietary code without license permission, arbitrary LLM command execution, global cloud device sync, automatic transmission law compliance claims, transmitting via SDR.

## Release strategy
Phase 0 architecture & read-only spike → Phase 1 analog → Phase 2 digital → Phase 3 local AI → Phase 4 SDR → Phase 5 compatibility/community. Public beta requires Phase 1 and Phase 2 physical test gates; later modules can follow as separately labeled betas.
