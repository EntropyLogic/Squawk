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

## Open items

- Ask RepeaterBook about application approval if a built-in integration is wanted.
- A JSON format (for example from a club's own API) can be added when a real source needs it.
- Location-aware search ("near me") would need the user's location; not implemented.
