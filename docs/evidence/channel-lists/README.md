# Channel lists: evidence

Rendered on 2026-11-23 with `docs/evidence/ui-polish/ui-shots.mjs` (IPC mocked). Repeaters and weather transmitters are synthetic, with made-up callsigns. "Springfield, IL" is a placeholder area, and the model limits are the mock's UV-5R-like values.

| File | Shows |
| --- | --- |
| `native-list-new.png` | New list with essentials for the area: weather (best + backup), calling frequencies and nearby repeaters, previewed by zone. |
| `native-list-new-model.png` | The same with a radio chosen (Baofeng UV-5R): its limits are shown, and bands it cannot receive (1.25 m, 6 m) are disabled. |
| `native-list-beside.png` | **Create** opens the new list "Home" beside the main list, as a second full Channel library grid with the same columns: "for Baofeng UV-5R · 10 of 128 memories · all fit", with 10 receive-only channels. |
| `native-list-beside-copied.png` | Copying across: two channels selected in the main list and **Copy to “Home”** (one was already there, so it was skipped), then a row dragged across. |
| `native-list-beside-edit.png` | Editing in the list beside: Add channel › Blank channel (simplex, with its own inspector), rename, then Undo. Its selection bar copies to the main list. |
| `native-list-details-drawer.png` and `native-list-details-drawer-main.png` | Channel details side by side: one drawer over the right edge, "In “Home”" for a row in the list beside. Clicking a row in the main list switches it to "In “Starter radio profile”". The harness logged `{"first":{"drawer":"Channel details: Home","name":"T9SPA"},"followed":{"drawer":"Channel details: Starter radio profile","name":"Weather RX","count":1},"back":"Channel details: Home"}`. |
| `native-list-beside-main.png` | **Make main** swaps them: "Home" in the main grid, the starter list beside it. |
| `native-list-switcher.png` | List ▾ switches between lists (radio profiles are not listed); an empty list made with essentials off. |
| `native-list-wontfit.png` | The starter list set to a UV-5R: "1 won't fit" and the Won't fit filter. The inspector says why ("this radio has no DMR mode"). |

The harness also logged these results:

```
native-list-beside-copied  {"rows":["WX2 162.400","WX5 162.450","2m Call 146.520","70cm Call 446.000","T9SPA",…,"DMR Example (RX)","Weather RX"],"main":4}
native-list-beside-main    {"main":"Home","beside":"Starter radio profile"}
```

## Checks

- `npx vitest run`: 205 passed. New tests:
  - `essentials`, `fit` and `reference` (parity with the core);
  - `list-copy` (copies between lists; removing channels also removes them from zones);
  - repository tests for lists (create, reopen last, fall back if gone, reset the starter only).
- `cargo test --no-default-features --lib`: 161 passed. New: `profile_list_shows_each_profiles_model_and_channel_count`.
- `cargo clippy --all-targets -- -D warnings`: clean, with and without default features.
- `npm run build` and `npx tsc --noEmit`: clean.
- Regression scenes still pass: library, My radios editor checks, radio-then-library, add channel near, send to radio, overview.
