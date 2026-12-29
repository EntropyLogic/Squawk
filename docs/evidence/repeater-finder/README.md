# Repeater finder: evidence

Rendered on 2026-11-22 with `docs/evidence/ui-polish/ui-shots.mjs`, in the desktop layout with mocked IPC. The mocked download and search return synthetic records with made-up callsigns; no real repeater data or location appears here. "Springfield, IL" is a placeholder area.

| File | Shows |
| --- | --- |
| `copilot-first-run.png` | A fresh install. The free directory starts downloading on first start; a notice says so and names the Settings switch. The parrot's card shows "Downloading…". |
| `copilot-first-run-done.png` | The download finished. The notice reports the repeater count, and the card is gone because a list now exists. |
| `copilot-directory-offer.png` | First-start download turned off and no lists: the parrot offers **Download**, which asks for confirmation first. |
| `native-settings-area.png` | Settings › Assistant: **Your area** and the **Download on first start** switch. |
| `native-add-channel-near.png` | Channel library › Add channel: near Your area, the town's weather channel first, then repeaters closest first with distances. DMR rows cannot be added here. |
| `native-add-channel-added.png` | Two repeaters added: their rows say Added, the channels appear in the grid, and the notices say no transmit settings were added. |
| `native-add-channel-done.png` | After Done: the new channel is selected in the inspector. |
| `native-add-channel-near-weather-added.png` | **Weather for Springfield, IL**: the best NOAA channel there (marked Best here) and a backup. Add puts it in as "WX2 162.400", receive-only. The harness uses made-up transmitter callsigns. |
| `native-add-channel-weather.png` | Searching "weather" with no town: the seven NOAA channels, each marked Weather. WX1 is already in the starter library. |
| `native-add-channel-weather-added.png` | **Add 6** adds the missing weather channels as receive-only; the notice says one was already there. |
| `native-add-channel-frequency.png` | Searching "146.9" with no town: repeaters on 146.9xx MHz. |
| `native-add-channel-ambiguous.png` | A town without a state that matches several states: the dialog asks for the state. |
| `native-add-channel-nolists.png` | No repeater lists: the dialog offers the free directory. |
| `copilot-near-me.png` | "Find repeaters near me" sent from the parrot. The harness logged the context the core received: `{"page":"Overview","homeArea":"Springfield, IL"}`. |

## Checks

- `cargo test --no-default-features --lib`: 160 passed, 36 ignored. The ignored tests need hardware, a model or the network.
- `cargo clippy --all-targets -- -D warnings`: clean (with and without default features).
- `npx vitest run`: 192 passed.
- `npx tsc --noEmit` and `npm run build`: clean.
- `python3 -I scripts/nwr-check.py ccl-data.js`: Squawk's best weather channel matched NOAA's own county coverage for 12 of 12 sample county seats in different states.
- The ignored live test `live_hearham_directory_downloads_and_parses`, run once by hand:
  - downloaded 10,153,909 bytes in about 3.5 s, with no redirect and within the 16 MiB limit;
  - parsed as `hearham-json`, keeping 20,927 repeaters and skipping 3,471 (non-operational or impossible frequencies).
