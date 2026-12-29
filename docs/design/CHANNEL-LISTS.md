# Channel lists

> **Since ADR-008 (2026-11-23):** where this note says channels are receive-only, that now applies only to non-amateur channels, assistant proposals, and amateur channels when **Settings › Channels › Transmit on amateur channels** is off. Otherwise, amateur channels made here also transmit: calling frequencies simplex, and repeaters on the input and access tone their list gives.

You can build channels before you have, or connect, a radio. The Channel library shows one **list** at a time. A list is a named profile not tied to a radio, such as "Home" or "Road trip", and it can optionally be made for a radio model. Radios keep their own profiles (read from the radio, on My radios). Channels move between the two only when you ask:
- **Send to radio** copies channels from a list into a radio's profile;
- **Open in library** shows a radio's channels in the library.

## Using it

- **The list bar**, above the library, holds:
  - **List ▾** to switch lists;
  - the list name (click to rename);
  - the radio it is for, and how well the list fits it;
  - **New list**;
  - **Send list to a radio…**.
- **New list** asks for:
  - a name;
  - optionally, the radio it is for (the CHIRP model list, no radio needed);
  - **Start with essentials for my area**: the area (prefilled from Settings › Your area), the bands, and whether to include weather, calling frequencies and nearby repeaters (up to N per band).

  It previews every channel, grouped into the zones it will create, before **Create**. Unticking essentials makes an empty list.
- **Essentials** (`src/domain/essentials.ts`) come only from data Squawk already has:
  - **Weather:** the NOAA transmitter that serves the area best, plus one receivable backup, from the core's NOAA table.
  - **Calling:** the simplex calling frequencies for the chosen bands (`src/domain/reference.ts`, kept identical to the core's list by a test).
  - **Repeaters:** the closest analog repeaters per band from the user's own repeater lists, via `repeaters_lookup`.

  Every channel is receive-only. Zones are "Weather", "Calling" and one "<band> repeaters" zone per band.
- **Radio fit** (`src/domain/fit.ts`, shared with Send to radio). With a radio chosen, the bar shows "N of M memories" and either "All fit" or "K won't fit". A **Won't fit** filter, a row mark and the inspector give the reason:
  - a mode the radio lacks;
  - outside its bands;
  - no memory left.

  The limits come from the model's CHIRP driver. DMR models and drivers that report no limits show "limits unknown".
- **Side by side.** **Create** opens the new list *beside* the main list, and **Side by side** in the list bar opens your most recent other list there. Both halves are the same Channel library page, with the same columns, inline editing, inspector, filters, grouping, Add channel, bulk actions, export, and undo and redo. The right-hand list has its own list bar, with **Make main** and **Close**. Its edits are kept in its own history (`src/library/useSideList.ts`) and saved 400 ms after the last change. Shortcuts (⌘Z, ⌘I) and snapshots belong to the main list.
  - **Channel details:** these are one column to the right of both lists, open by default as in the single-list view. They show the channel you last selected in either list, and the header says which list it is in.
    - **Hiding and showing:** the details button in either toolbar, ⌘I, ✕ or Esc. The column can be resized.
    - **How it's built:** each list draws its own inspector into the shared column with a portal, so edits go through that list's editor.
  - **Copying:** select rows and use **Copy to “…”** (bulk bar or right-click), or drag rows between the two, in either direction.
  - **Copies:** a copy gets a new id and keeps the channel's own settings. Memory slots and links to contacts, group lists and radio IDs in the other list are dropped (`src/domain/listCopy.ts`). A transmit frequency is kept only if the user set one, and channels already in the target are skipped.
  - **Saving:** each save of the list beside uses the expected head. A draft with validation errors is kept on screen and not saved, like the main list.
- **Start-up:** Squawk reopens the list you used last (`squawk.lastList`), falling back to the starter profile if that list is gone. Radio profiles are never reopened this way.

## Rules kept

- **Writing.** Lists are never written directly. Writing still needs a radio profile from a read or an image import, Send to radio, the write preview, typed approval and the allowlist.
- **Storage.** New lists are saved by the existing `profile_save` (a new id `list-…`, with no expected head). The core validates them like any profile. `profiles_list` now also returns each profile's radio model and channel count.
- **Reset.** "Reset to sample" resets the starter profile, not whichever list is open. It used to save the starter over the open profile's head.
- **Deleting channels.** Deleting a channel in the library now also removes it from its zones. Before, the zone pointed at a missing channel, the profile failed validation and stopped saving. Every essentials list puts its channels in zones, so trimming one would have hit this.

## Not built yet

- Removing a list. Deletes are blocked in the store, so this needs a "hidden" flag and a migration.
- Zones and reordering in the library.
- CSV import.
- Copying a list as a starting point.
- Offering your lists right after a radio is read.
