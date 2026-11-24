# Radio team plans: evidence

Rendered on 2026-11-24 with `docs/evidence/ui-polish/ui-shots.mjs` (IPC mocked). The repeaters are synthetic, with made-up T9 callsigns. "Springfield, IL" is a placeholder area.

| File | Shows |
| --- | --- |
| `native-radio-team-plan.png` | **Team plan** in the Channel library. Four tactical simplex channels from the 2 m simplex segment (147.420–147.510), the 2 m and 70 cm calling frequencies, two nearby repeaters per band with their listed input and tone, and NOAA weather (listen only). Every channel is numbered, and channel N is memory N on every radio. |
| `native-radio-team-share.png` | **Share with team…** for a list. It saves a printable channel card, and a CHIRP import file fitted to a chosen model. Here, for the Baofeng UV-5R: 3 of 4 channels go into memories 1–3, three names are shortened to 7 characters, and the DMR channel is left out with its reason. |

Checks: `npx vitest run tests/radio-team.test.ts`: 5 passed. These cover:
- fixed numbering from data only;
- no transmit outside amateur bands, and none at all with the setting off;
- CHIRP CSV duplex, offset, tone modes, split and listen-only;
- fitting to a model (memory N, shortened names, left out with a reason, memory limits);
- the card's escaping.

No radio was written. Programming radios from Squawk, at fixed channel numbers, is the next step. It will write only models on the write allowlist (the BF-F8HP, after its stage C write test).
