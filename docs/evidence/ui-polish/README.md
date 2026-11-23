# UI polish pass: evidence

Before and after screenshots of the polish pass on the workstation redesign. Before is commit `2b5fad1`; after is the polish commit on `ui-redesign`. They use the same script (`ui-shots.mjs`), mock data, window sizes and privacy rules as `docs/evidence/ui-redesign/`:
- native IPC is mocked with recorded data;
- frequencies, ports and recording paths are blurred;
- the Signal lab uses the generic 146.520 MHz calling frequency.

| Set | Sizes | Files |
|---|---|---|
| `before/*-dark.png` | 1440 × 900, dark | 19 screens (all) |
| `before/*-dark-1280.png` | 1280 × 800, dark | 8 key screens |
| `after/*-dark.png` | 1440 × 900, dark | 19 screens (all) |
| `after/*.png` without a suffix | 1440 × 900, light | 19 screens (all) |
| `after/*-dark-1280.png` | 1280 × 800, dark | 8 key screens |
| `after/*-dark-1728.png`, `after/*-dark-1920.png` | 1728 × 1117 and 1920 × 1200, dark | 4 key screens each |

The 8 key screens:
- Overview;
- My radios, write review;
- Channel library, radio profile and multi-selection;
- Digital studio, GD-77 contacts;
- Signal lab, simulator running;
- Assistant;
- Compatibility.

New scene: `native-assistant-setup` shows the assistant when Ollama is not running, with mocked status only.

**Automated layout check:** every capture also scans for horizontal page scrolling, scroll containers wider than their box, and elements past the window edge. The final run reports **no findings** for any of the 19 screens:
- 1280 × 800, all screens;
- 1440 × 900, all screens in both themes;
- 1728 × 1117 and 1920 × 1200, the key screens.

Before the pass, it found:
- the Digital studio channel table scrolling sideways at 1440 and 1280;
- the browser assistant's prompt row overflowing at 1280.

Re-render: see `docs/evidence/ui-redesign/README.md`. The script also takes `--size=WxH` and `--suffix=`.
