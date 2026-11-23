# Repeater finder: evidence

Rendered on 2026-11-22 with `docs/evidence/ui-polish/ui-shots.mjs`, in the desktop layout with mocked IPC. The mocked download returns a synthetic source; no real repeater data or location appears here. "Springfield, IL" is a placeholder area.

| File | Shows |
| --- | --- |
| `copilot-first-run.png` | A fresh install. The free directory starts downloading on first start; a notice says so and names the Settings switch. The parrot's card shows "Downloading…". |
| `copilot-first-run-done.png` | The download finished. The notice reports the repeater count, and the card is gone because a list now exists. |
| `copilot-directory-offer.png` | First-start download turned off and no lists: the parrot offers **Download**, which asks for confirmation first. |
| `native-settings-area.png` | Settings › Assistant: **Your area** and the **Download on first start** switch. |
| `copilot-near-me.png` | "Find repeaters near me" sent from the parrot. The harness logged the context the core received: `{"page":"Overview","homeArea":"Springfield, IL"}`. |

## Checks

- `cargo test --no-default-features --lib`: 155 passed, 36 ignored. The ignored tests need hardware, a model or the network.
- `cargo clippy --all-targets -- -D warnings`: clean (with and without default features).
- `npx vitest run`: 186 passed.
- `npx tsc --noEmit` and `npm run build`: clean.
- The ignored live test `live_hearham_directory_downloads_and_parses`, run once by hand:
  - downloaded 10,153,909 bytes in about 3.5 s, with no redirect and within the 16 MiB limit;
  - parsed as `hearham-json`, keeping 20,927 repeaters and skipping 3,471 (non-operational or impossible frequencies).
