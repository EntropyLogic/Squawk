# Channel lists: evidence

Rendered on 2026-11-23 with `docs/evidence/ui-polish/ui-shots.mjs` (IPC mocked). Repeaters and weather transmitters are synthetic, with made-up callsigns. "Springfield, IL" is a placeholder area, and the model limits are the mock's UV-5R-like values.

| File | Shows |
| --- | --- |
| `native-list-new.png` | New list with essentials for the area: weather (best + backup), calling frequencies and nearby repeaters, previewed by zone. |
| `native-list-new-model.png` | The same with a radio chosen (Baofeng UV-5R): its limits are shown, and bands it cannot receive (1.25 m, 6 m) are disabled. |
| `native-list-created.png` | The new list "Home": the list bar shows "for Baofeng UV-5R · 10 of 128 memories · All fit", with 10 receive-only channels. |
| `native-list-switcher.png` | List ▾ switches between lists (radio profiles are not listed); an empty list made with essentials off. |
| `native-list-wontfit.png` | The starter list set to a UV-5R: "1 won't fit" and the Won't fit filter. The inspector says why ("this radio has no DMR mode"). |

The harness also logged `native-list-created`:

```
{"bar":"ListHomefor Baofeng UV-5R10 of 128 memoriesAll fitNew listSend list to a radio…","rows":10,"lastList":"list-…"}
```

## Checks

- `npx vitest run`: 202 passed. New tests: `essentials`, `fit`, `reference` (parity with the core), and repository tests for lists (create, reopen last, fall back if gone, reset the starter only).
- `cargo test --no-default-features --lib`: 161 passed. New: `profile_list_shows_each_profiles_model_and_channel_count`.
- `cargo clippy --all-targets -- -D warnings`: clean, with and without default features.
- `npm run build` and `npx tsc --noEmit`: clean.
- Regression scenes still pass: library, My radios editor checks, radio-then-library, add channel near, send to radio, overview.
