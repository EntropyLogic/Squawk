# ADR-007 — Repeater lists from user-chosen sources, and Squawk's one outbound network path

- **Status:** Accepted (2026-11-22), Phase 3 (brief item 5, owner request "for sure do this").
- **Context documents:** PRD "Repeater explorer: only licensed/approved API data; show provenance, date and regional uncertainty. Never invent local repeater availability."; AGENTS.md "No cloud telemetry, tracking, scraping or remote AI dependencies by default."

## Context

The assistant should be able to help with repeaters. That needs repeater data, and the data has owners and terms. Research on 2026-11-22:

- **RepeaterBook** is the largest database. Its export terms grant exporting to registered users for their own personal, non-commercial use, without redistribution. Its API needs an approved application and tokens, and bulk extraction or mirroring needs written permission ([legal](https://www.repeaterbook.com/about/legal), [exports](https://repeaterbook.com/wiki/doku.php?id=exports), [API](https://www.repeaterbook.com/wiki/doku.php?id=api)).
- **No clearly open-licensed repeater API was found.** OpenRepeater publishes a read-only API with no stated data licence.

## Decision

1. **Squawk ships no repeater data and no preconfigured online source.**
2. A *source* is either a CSV file the user imports or an `https://` address the user adds. In both cases the user records where the data comes from and its terms (a required note), and confirms they may use it.
3. **The only outbound network path** (`sources/fetch.rs`) downloads a web source **when the user presses Refresh and confirms the address**:
   - nothing in the background, and never on behalf of the assistant;
   - HTTPS only, through the operating system's TLS and trust store;
   - no redirects (reported instead), no cookies, credentials or custom headers beyond a fixed User-Agent;
   - a 20 s deadline and a 5 MB cap;
   - addresses on this computer or a private network are refused.
4. Each import or refresh **replaces** the source's stored copy in one transaction. The record keeps:
   - origin and import time;
   - SHA-256 and size of the exact bytes;
   - format and row numbers.

   The audit log records the host, not the full address (it may contain a location).
5. The assistant gets one read tool, `search_repeaters`, over the **stored copies only**.
   - Results omit free-text comments (the likeliest place for injected instructions) and cap names.
   - Results are labelled as possibly out-of-date data, not instructions.
   - A channel proposal on a repeater's output frequency carries that record's provenance (source, origin, row, import date), which the plan card shows.
   - Proposals are receive-only. Input frequency, offset and access tone are shown for reference and never turned into transmit settings.
6. Formats: CHIRP CSV (what CHIRP and RepeaterBook's "CHIRP" export produce) and generic CSV with recognisable headers. Rows that do not make sense are skipped with a reason, never guessed.

## Dependency

`ureq` 3 with `default-features = false, features = ["native-tls"]`. It uses Security.framework on macOS, SChannel on Windows and OpenSSL on Linux. Licences:

- all crates are MIT or Apache-2.0;
- `webpki-root-certs` (Mozilla's CA list, compiled in even though Squawk uses the platform trust store) is CDLA-Permissive-2.0;
- Linux builds must link OpenSSL 3.x (Apache-2.0), because OpenSSL 1.x's licence is GPL-incompatible.

No other HTTP or socket code exists outside `agent/ollama.rs` (loopback only). A Rust test and a vitest check enforce this.

## Consequences

- Users with a RepeaterBook account can import its CHIRP export for personal use; Squawk does not redistribute it.
- Using RepeaterBook's API directly would need RepeaterBook's approval of Squawk as an application, and a decision about token storage. That is not done.
- Data can be stale or wrong. Every result and proposal says so, and "Listen" adds receive-only channels only.

## Amendment, 2026-11-22: a built-in free directory, downloaded on first start

The project owner asked for repeater search that works for anyone who opens Squawk, with no account or token. RepeaterBook needs a per-user token and forbids redistribution, and Open Repeater needs a key. HearHam's directory (`https://hearham.com/api/repeaters/v1`) needs neither. HearHam describes its data as "free to use and free to use in your application".

1. **Built-in source.** The address lives in the Rust core (`sources::PRESETS`), not in the interface. `sources_add_preset` only records it and downloads nothing.
2. **Network on first start.** Squawk downloads the directory once when it first starts and has no repeater lists. The download is about 10 MB and uses the same `sources_refresh` command as before, which remains the only network command.
   - A notice says so while it runs.
   - **Settings › Assistant › Free repeater directory** turns it off.
   - Each start makes at most one attempt, and only until the download first succeeds. Removing the list afterwards does not bring it back.
   - Otherwise, the parrot panel and Assistant › Repeater lists offer a **Download** button.
   - This changes rule 1 above ("only on an explicit user action") for this one built-in source. No personal data is sent; HearHam sees the user's IP address.
3. **Not bundled.** Each user downloads their own copy. Squawk does not ship or redistribute HearHam data.
4. **Format.** HearHam JSON is parsed (`sources/json.rs`):
   - non-operational entries and impossible frequencies are skipped;
   - coordinates, tones and DCS codes are kept;
   - "YSF/FM" and similar modes are treated as FM, with a note.

   CSV imports also read Lat/Long and State columns now.
5. **"Near me".** The user types a town in **Settings › Assistant › Your area**. It is kept in this computer's web storage, sent only to the local model as context, and searched only in the user's own lists. Squawk does not use GPS, IP geolocation or any network lookup to find the user.
6. **Places and routes are found offline.** A town is placed at the median of its records' coordinates in the user's lists, and only when they agree (75% within 40 km); otherwise Squawk asks. Route search keeps repeaters within a corridor around the straight line between towns. See `docs/design/REPEATER-FINDER.md`.

## Open items

- Ask RepeaterBook about application approval if a built-in integration is wanted.
- Routes follow straight lines between the places named, not roads. Naming a town on the way (`via`) bends the line.
