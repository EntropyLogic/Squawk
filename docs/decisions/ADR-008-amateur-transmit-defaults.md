# ADR-008: New amateur channels transmit as well as receive

Status: accepted, 2026-11-23, by the project owner.

## Context

Until now, Squawk never set a transmit frequency for the user (AGENTS.md, SAFETY.md). Every channel it created was receive-only, and the user had to enter each transmit frequency by hand, typing it twice. The project owner asked for this to change:

> "I want the app to default to both receive and transmit for frequencies that are amateur. The liability is on the user to do what is right in terms of their privileges."

Other programming tools work this way too: CHIRP makes a new memory simplex.

## Decision

New channels on amateur frequencies transmit as well as receive. The amateur bands, using US edges (`src/domain/bands.ts`), are:

| Band | Range |
|---|---|
| 10 m | 28–29.7 MHz |
| 6 m | 50–54 MHz |
| 2 m | 144–148 MHz |
| 1.25 m | 222–225 MHz |
| 70 cm | 420–450 MHz |
| 33 cm | 902–928 MHz |
| 23 cm | 1240–1300 MHz |

- **Simplex.** These channels transmit on the receive frequency:
  - the calling frequencies;
  - a blank new channel (146.520 MHz);
  - a frequency saved from the Signal lab.
- **Repeaters from the user's repeater lists:** transmit on the input frequency **the list gives**, with its access tone (standard CTCSS) or DCS code. A record without an input stays receive-only. Nothing is guessed, and both input and output must be amateur.
- **Non-amateur frequencies** stay receive-only: NOAA weather, marine, aviation, broadcast, FRS/GMRS and the rest.
- **Changing a simplex channel's receive frequency** keeps it simplex, or makes it receive-only if the new frequency is not amateur.
- **The switch.** **Settings › Channels › Transmit on amateur channels** controls this. It is on by default, and with it off Squawk behaves as before.
- **Bulk action.** **Transmit on receive** in the library's bulk bar turns selected amateur channels into simplex channels. Existing channels are never changed without that action.
- **Validation.** The validator still adds its "transmit needs authorization" warning, which the conformance corpus tests rely on. The Channel library no longer counts it as an issue, so warnings stay meaningful.

## What does not change

- **Responsibility.** The operator is responsible for transmitting only where their licence allows. Squawk does not check licences or regulations, and the Settings and add dialogs say so.
- **Writing.** Nothing reaches a radio without the write preview, which lists every transmitting memory, the typed approval and the model allowlist. Squawk itself never transmits.
- **The model never supplies transmit values.** The gateway still refuses any transmit argument from the model. The store still rejects an assistant draft (`source = 'agent-draft'`) with a transmit frequency.

## The assistant (amended 2026-11-23)

The owner asked that repeaters the assistant suggests should be transmittable too. With the setting on (the UI sends it as `amateurTx` in the request context), the **core** adds the transmit side to an assistant proposal, but only from data:

- **A repeater from the user's lists:** the record's listed input and access tone (or DCS). The channel's source becomes `import`, because its values come from the list, not the model.
- **A calling frequency from Squawk's reference list:** simplex, source `import`.
- **A frequency the user typed, or had on screen:** simplex, source `manual`.

These stay receive-only (`agent-draft`):
- weather and other non-amateur frequencies;
- DMR channels;
- anything when the user's request says "receive-only" or "listen only";
- everything when the setting is off or no context is sent.

The plan card's summary says what each channel transmits on, and the trip list follows the same rules. Tests: `with_the_amateur_setting_repeaters_transmit_on_their_listed_input_and_weather_stays_receive_only` and `a_frequency_the_user_typed_is_simplex_unless_they_ask_for_receive_only`. The band edges in `agent/reference.rs` match `src/domain/bands.ts`, and a test checks that.
- **Other regions.** Other regions' band plans differ, so the US edges are documented as such.

## Consequences

- AGENTS.md and SAFETY.md now carry this as an explicit, owner-approved exception to "never infer a transmit frequency".
- The Repeater lists panel's **Listen** button is now **Add**, and the wording that promised "receive-only" changed throughout.
- The transmit dialog has **Same as receive (simplex)** for entering a transmit frequency by hand.
