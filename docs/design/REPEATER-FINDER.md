# Repeater finder and trip lists

> **Since ADR-008 (2026-11-23):** where this note says channels are receive-only, that now applies only to non-amateur channels, assistant proposals, and amateur channels when **Settings › Channels › Transmit on amateur channels** is off. Otherwise, amateur channels made here also transmit: calling frequencies simplex, and repeaters on the input and access tone their list gives.

The assistant can find repeaters near a town ("repeaters near me") or along a trip, and can propose a channel list for the trip. It works offline from the user's own repeater lists. It never invents a repeater, a callsign or a frequency.

## Data

- **Repeater lists** come from the user (ADR-007):
  - the free HearHam directory, downloaded once on first start unless turned off;
  - a CHIRP or generic CSV;
  - a HearHam JSON file;
  - a web list the user added.
- **Coordinates.** Migration 6 adds `lat` and `lon` to `repeaters`. The values are checked to be in range, and a partial index covers located rows. CSV imports read `Lat`/`Latitude` and `Long`/`Lon`/`Lng`/`Longitude`. A `State` column is appended to the town ("Springfield" + "Illinois" becomes "Springfield, Illinois"), so towns with the same name in different states stay apart.
- **Reference list** (`agent/reference.rs`): fixed US allocations that do not depend on where the user is.
  - the seven NOAA Weather Radio channels (NFM);
  - the national simplex calling frequencies on 6 m, 2 m, 1.25 m and 70 cm (FM, from the ARRL band plan).

## Tools (schema `agent-action-v3`)

| Tool | Kind | What it does |
| --- | --- | --- |
| `find_repeaters` | read | Repeaters near one place (`near`) or along a route (`near` → `via` → `to`), within `radius_km`. Can filter by band and mode. Returns the distance along and from the route. |
| `reference_frequencies` | read | The reference list (`weather`, `calling` or `all`). |
| `propose_trip_list` | propose | A complete trip plan in one proposal set (see below). |

Results from `find_repeaters` and `reference_frequencies` are recorded as provenance. A later `propose_add_rx_channel` can then use their values, and the plan card shows where each value came from:

- a repeater shows "From “list” (origin), row N, updated date";
- a reference channel shows "From Squawk's reference list (NOAA Weather Radio (US))".

### `propose_trip_list`

Defaults:

- bands 2 m and 70 cm;
- 25 km corridor (5–60 km);
- up to 12 repeaters (at most 20).

The proposal set contains:

1. **Repeaters.** Analog repeaters only (DMR and other digital modes are listed as skipped), spread evenly along the route in driving order. Each is a receive-only channel on the repeater output, named from its callsign. Input, offset and access tone are never turned into transmit settings.
2. **Weather.** The seven NOAA channels, if `weather` (default on).
3. **Calling.** The calling channels for the chosen bands, if `calling` (default on). Duplicates already in the profile are skipped.
4. **Zone.** A zone "From to To" holding all of the above.

If the user has no repeater lists, only the weather and calling channels are proposed, and the reply says how to get the free directory.

## Finding places offline

`sources/route.rs` does the place matching and route maths:

- **Matching a town.** A typed place ("St. Paul MN", "Saint Paul, Minnesota") is normalised: saint → st, mount → mt, fort → ft, and the state is recognised as a code or a full name. The place matches a record only on the record's town (the first comma part, minus trailing region words), so:
  - "West Springfield" and "Springfield Gardens" are not "Springfield";
  - if both sides name a state, the states must agree.
- **Locating it.** The place's position is the median of its matching records' coordinates. Records that name the state come first. The answer counts only if 75% of those records lie within 40 km of the median. If they are spread over several areas (Portland, OR and Portland, ME), the tool says the place is ambiguous and the model asks the user.
- **The corridor.** The route is the straight line through `near`, `via` and `to`, measured with an equirectangular projection. A repeater counts if it lies within the corridor. `spread()` then samples evenly along the route, so one city's many repeaters do not crowd out the rest of the trip.
- **Fallback.** If the endpoints cannot be located (a list without coordinates), the planner matches town names and says it did.

## Add channel (Channel library)

**Add channel** in the library (and in the My radios channel editor) opens a search over the user's lists. Without the desktop app it adds a blank channel as before.

- **Search box:** a callsign, a town, or a frequency. A frequency covers the digits typed: "146.94" finds 146.940–146.9499 MHz, and "146" finds all of 146 MHz.
- **Near:** a town and state, prefilled from Your area. Results are sorted closest first, with distances, within 10, 25 or 50 mi (15, 40 or 80 km outside the US). The search box then narrows those results.
- **Band:** any band, or one amateur band.
- **Results:** one row per repeater. **Add** puts in a receive-only channel and the dialog stays open for more. DMR and other digital repeaters cannot be added here, and a repeater already in the library shows **In library**.
- **Weather for your town.** When the search locates a town, a **Weather for <town>** group sits above the repeaters:
  - the NOAA channel you should hear best there, marked **Weather** and **Best here**;
  - up to two backups on other frequencies that should also reach the town.

  Each row shows the transmitter, its distance and its power, plus **Add**. The channel is named "WX2 162.400" and is receive-only.
- **Weather without a town.** Typing "weather", "wx", "noaa", "wx3" or "162.5" with no town lists the seven channels, with **Add all**.
- **Badge.** Every weather row, and any repeater-list entry on a weather frequency, carries the blue Weather badge with a cloud.

### Which weather channel

`src-tauri/src/sources/nwr.rs` holds NOAA's transmitter list: 1,035 transmitters with callsign, frequency, position and power. It is compiled in, so it works offline for everyone. NOAA's data is a US government work in the public domain.

- **Making the table.** `scripts/nwr-transmitters.py` builds it from the file NOAA's station pages use (`/source/nwr/JS/ccl-data.js` on weather.gov), parsing it as JSON only. Squawk never downloads it.
- **Snapshot.** The table is dated `AS_OF`. Temporary outages are not included.
- **Scoring.** The best channel has the strongest expected signal: distance ÷ (65 km × √(power ÷ 1000 W)). NOAA quotes about 40 miles of reliable reception for 1,000 W on level terrain, and signal strength grows with the square root of power. A pick more than twice its expected range away is labelled "may be weak here".
- **Check against NOAA.** `scripts/nwr-check.py` compares the pick with NOAA's own county coverage for 12 sample county seats in different states, and all 12 matched (2026-11-23).

The seven channel names also live in `src/domain/weather.ts`; `tests/weather.test.ts` checks that they match the core's reference list.
- **Blank channel** adds the old default (146.520 MHz, receive-only) for editing in the inspector.
- **No lists:** the dialog shows the free directory card instead.

The core command is `repeaters_lookup` (`sources::lookup`). It is local and read-only, and runs off the main thread. Place statuses:
- `located` (with distances);
- `town-name` (a list without coordinates, matched by name);
- `ambiguous` (towns with this name in different states);
- `not-found`.

`src/domain/repeaterChannel.ts` builds the channel, and the Repeater lists panel uses it too:
- the name is the callsign;
- it receives on the repeater output;
- the output tone becomes the receive tone only if it is a standard CTCSS tone, so the channel always validates;
- there is never a transmit frequency.

## "Near me"

- **Your area.** Settings › Assistant has a **Your area** field (a town and state, at most 60 characters). It is stored in this computer's web storage.
- **Sent as context.** Each request includes it as `homeArea` in the context, which the core checks like every other context field. The context note tells the model to use it for "near me", "around me" and "here".
- **Visible.** The parrot's "Sharing with the local model" line shows it.
- **If it is empty,** the model asks which town and state.
- **No lookups.** Squawk never looks the area up online; it is only matched against the user's lists.

## Safety

- Every proposal is receive-only and goes through the normal plan review. Nothing is applied until the user approves it, and nothing is written to a radio.
- The gateway rejects any proposal value that did not come from the user, the context, a retrieved record or the reference list.
- Model output is still parsed against the allowlist. The new tools only read the local database or build proposals.

## Tests

- `sources/route.rs`: name variants, look-alike towns, ambiguity, route order and even spreading.
- `sources/json.rs`: the HearHam format, skips, tones, DCS and modes.
- `sources/csv.rs`: coordinates and state columns.
- `sources/mod.rs`: typed frequencies, and the library lookup (near with distances, narrowed by text, frequency and band, ambiguous, town name, not found).
- `sources/nwr.rs`: the table loads (all rows, the seven channels, valid positions). A transmitter's own site picks that transmitter, and backups are on other frequencies. Nothing is picked mid-Pacific. A strong distant transmitter beats a weak near one.
- `tests/weather.test.ts`: the weather list matches the core's reference list, search words and frequencies, and valid receive-only channels.
- `tests/repeater-channel.test.ts`: the channel built from a record (output, tone, name, refusal of digital modes).
- `agent/gateway_tests.rs`: a trip list (route order, receive-only, provenance, zone), the no-list case, a "near" search with provenance, and the area in the context note.
- Ignored tests, run by hand:
  - `live_hearham_directory_downloads_and_parses` (network): 10.2 MB in about 3.5 s, 20,927 repeaters kept and 3,471 skipped;
  - `real_hearham_file_plans_a_route` (a local copy).
- Screenshots: `docs/evidence/repeater-finder/`.
