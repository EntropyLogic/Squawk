# QDMR worker and adapter contract v3 (Phase 2)

**Status:** Phase 2 specification. No `write` method exists. `dmrconf write`, `write-db`, `--init-codeplug`, `--update-device-clock`, `--auto-enable-*` and `--ignore-limits` are **never** passed by the worker. A test scans the worker source for them.

Evidence that shaped this spec: `docs/evidence/phase-2/qdmr-spike.md`. In short, `dmrconf` 0.15.1 round trips are **not lossless** for several radios (settings drift on re-encode), so Squawk must verify every untouched entity and setting.

## Provisioning

- `dmrconf` comes from Homebrew (`brew install qdmr`, owner-approved 2026-11-20). The expected version is **0.15.1**; `probe` reports any other version and `hello` refuses one.
- `scripts/qdmr-dev-setup.sh` creates `${SQUAWK_QDMR_HOME:-$HOME/.cache/squawk/qdmr}/venv` with hash-pinned **PyYAML 6.0.3** (`--require-hashes --only-binary=:all:`). It locates `dmrconf` and records its path and version in `${SQUAWK_QDMR_HOME}/DMRCONF` (two lines: path, version).
- Launch: `<venv>/bin/python -I -B adapters/qdmr/qdmr_worker.py --dmrconf <path>`, with a scrubbed environment and `HOME` set to a per-session directory.
- Every `dmrconf` invocation uses `subprocess.run([...], shell=False, env={"PATH": "/usr/bin:/bin", "HOME": <session dir>, "LANG": "C"}, timeout=…)`, an argv list built from validated values only (radio key from `--list-radios`, files in the private temp dir), and `--loglevel warning`. stdout and stderr are captured, bounded to 64 KiB, and sanitized (temp paths replaced). No shell.

## Contract v3

The envelope is unchanged (`v: 1`). `hello.contractVersion: 3`. Methods are v2's plus **`encode_profile`**. The supervisor allows each worker only the methods of its own contract version. CHIRP stays on v2.

### Model ids

`qdmr:<key>`, where `<key>` is a key from `dmrconf --list-radios` (for example `qdmr:d878uv`, `qdmr:gd77`). `list_models` parses the table into `{id, vendor: Manufacturer, model: Name, variant: "", cloneMode: true}`.

### Methods

| Method | Behaviour |
|---|---|
| `hello` / `probe` | `probe.details`: `{dmrconf: path-basename, dmrconfVersion, pyyaml}`. `installed: false` if `dmrconf` is missing or not 0.15.1 |
| `capabilities(model)` | read/decode/encode `upstream-reference`; write/firmware/transmit `disabled`; `features: null`; notes say that QDMR re-encode is not guaranteed lossless |
| `discover` | Lists serial ports **without opening them** (as the CHIRP worker does). Never runs `dmrconf detect`, which talks to the device. |
| `read_image(port, expectedModel)` | **Experimental, unverified on hardware.** `dmrconf read --radio=<key> --device=<port> out.dfu` with a 15 min timeout; a cancel kills `dmrconf`. Errors: the device is not found or permission denied → those codes; radio not detected or wrong model → `INVALID_IMAGE`; anything else → `DISCONNECTED`. Never retries. Result: the binary codeplug (`identity.model` = the selected id). |
| `identify_image` | Binary codeplugs do not self-identify. Returns `model: null`, and the user must choose. YAML input is detected and reported as `metadata.format: "qdmr-yaml"` (accepted by `decode`). |
| `decode(model, imageB64)` | Accepts a binary codeplug (`dmrconf decode --radio=<key>`) **or** QDMR YAML text (starts with `---`/`version:`; validated by `dmrconf encode` → `decode` first). Parses the YAML (see Parsing), then maps to profile **v3** plus the lossless `memories` = **entity views** (below), plus `unmapped`, plus `opaque: {settingsSha256, rawSize, yamlVersion}` |
| `encode_profile(model, imageB64, profile)` | Lossless merge: decode the base to YAML; apply the profile (see Merge); write the YAML; `dmrconf encode --radio=<key>`; decode the candidate again from the new binary. Result: `{imageB64, size, sha256, memories: <candidate entity views>, messages}`. `dmrconf` warnings and errors become messages (`level` warning or error, text sanitized). A non-zero exit or a missing output file → an `error` message, and the base image is returned unchanged. |
| `export_image(model, imageB64)` | `{imageB64: <QDMR YAML of the image>, fileName: "<key>_<sha12>.yaml"}`. QDMR (GUI) and `dmrconf` can load this YAML. |

### Parsing `dmrconf` YAML

- Use `yaml.load` with a **custom SafeLoader subclass** that maps the tags `!default` and `!selected` (and any other `!tag` on a scalar) to a `Tagged(tag, value)` object, which a matching representer writes back unchanged.
- Bound the input: the YAML text must be ≤ 8 MiB, there must be **no aliases or anchors** (reject them, which blocks billion-laughs), nesting depth must be ≤ 64, and there must be ≤ 200 000 nodes.
- Re-dump with `sort_keys=False, allow_unicode=True, default_flow_style=False`, preserving key order.

### Entity views (`memories` for contract v3 workers)

Each entity view is an object with a unique string **`key`** of the form `"<kind>:<id>"`, plus `kind`, `id` and `data` (the exact YAML mapping for that entity, normalized to JSON: `Tagged` becomes `{"$tag": tag, "value": v}`). Kinds:

- `settings` (key `settings:`)
- `radioId`, `contact`, `groupList`, `channel`, `zone`
- `positioning`, `roamingChannel`, `roamingZone`, `scanList`
- `other:<top-level key>` for any remaining top-level block (e.g. `commercial`, `sms`)

The supervisor treats `key` as the identity. (CHIRP memories use an integer `number`; the supervisor accepts either, unique per list.)

### Mapping QDMR ⇄ profile v3

| Squawk | QDMR | Notes |
|---|---|---|
| `radioIds[]` `{id,name,dmrId}` | `radioIDs[].dmr {id,name,number}` | |
| `defaultRadioId` | `settings.defaultID` | |
| `contacts[]` `{id,name,dmrId,kind}` | `contacts[].dmr {id,name,number,type}` | `GroupCall`→`group`, `PrivateCall`→`private`, `AllCall`→`all-call`. Non-`dmr` contacts (DTMF etc.) → `unmapped`, kept |
| `groupLists[]` | `groupLists[] {id,name,contacts}` | |
| DMR channel | `channels[].dmr` (also legacy `digital`) | `rxFrequency`/`txFrequency` `"<f> MHz"` strings, also bare numbers on input. `rxOnly: true` ⇄ `txMHz: null`: **encode keeps the base txFrequency** (or rx for new channels) and sets `rxOnly: true`; Squawk never invents a TX frequency. `admit` `Always`/`Free`/`ColorCode` ⇄ `always`/`channel-free`/`color-code`. `timeSlot` `TS1`/`TS2` ⇄ 1/2. `contact` ⇄ `contactId`; `groupList` ⇄ `groupListId`; `radioId` (tagged default ⇄ absent) ⇄ `radioId` |
| Analog channel | `channels[].analog` | `bandwidth` `Narrow`/`Wide` ⇄ mode `NFM`/`FM`. `rxTone`/`txTone` `{ctcss: hz}` / `{dcs: code}` (negative or `i` suffix = inverted; follow QDMR's representation and round-trip it) ⇄ squelch. Non-standard tones → `unmapped` |
| `slot` | position in `channels` (0-based) | informational; QDMR addresses channels by id |
| `zones[]` `{channelIds, channelIdsB}` | `zones[] {A, B}` | |
| (not mapped) | `power`, `timeout`, `vox`, `aprs`, `roaming`, `extended`, `anytone`/`tyt`/`opengd77` blocks, `settings`, `positioning`, `scanLists`, `commercial`, `sms` | always kept verbatim |

### Merge rules (`encode_profile`)

The merge is lossless by construction:

- Entities are matched by `id`.
- For an entity in both the base and the profile, **only Squawk-mapped fields whose value differs are written**. Every other key is left untouched.
- An entity in the profile but not the base is added with QDMR defaults: `power: High`, `timeout: !default ""`, `vox: !default ""` for DMR channels. Mirror the shape of the decoded examples.
- An entity in the base but not the profile is removed only for the mapped kinds (radioId, contact, groupList, channel, zone). References to removed ids in other entities become **error messages**, never silent dangling references.
- Channel order follows the profile's `slot` order, then any base-only channels.

## Entity ids are positional (finding, 2026-11-20)

Binary codeplugs carry no entity ids. `dmrconf decode` numbers entities by position (`ch1`, `cont1`, `grp1`, `id1`, `zone1`, `scan1`, …), so:

- importing a QDMR YAML file replaces its ids with positional ones (the import decodes through the radio's binary format);
- deleting an entity renumbers every later entity of that list, and every reference to them;
- new entities (Squawk ids such as `sq-k-…`) come back with positional ids.

Both sides therefore align ids before comparing anything. Expected candidate order per list = the base order without the entities the user removed, followed by the added ones in the order the worker appends them (profile order; channels by `slot`, unslotted last). Candidate ids are mapped back position by position, and every string equal to a mapped id is translated, except `name`, `introLine1` and `introLine2`.

- The worker (`align_ids` / `translate_ids`) returns `encode_profile` entity views with the profile's ids, and reports count mismatches as errors.
- The Rust core (`dmr.rs`: `expected_order`, `align_candidate`, `translate_views`, `translate_profile`) does the same from its **own** decode of the candidate. It blocks if counts differ (`dmr.count-mismatch`) or if the worker's views disagree with the core's (`dmr.worker-mismatch`).

## Verification in the core (write preview)

For a profile bound to a QDMR backup, `write_preview`:

1. decodes the base backup and computes the touched entity keys (mapped fields that differ; `settings:` if the default radio ID changes);
2. returns "no changes" without encoding if nothing is touched;
3. calls `encode_profile`, decodes the candidate independently, and aligns ids;
4. blocks on any of the following: worker error messages; an untouched entity or the settings block changed (`dmr.drift`) or removed; an unexpected entity; a count mismatch; a field the candidate did not store (`dmr.not-stored`); a lost receive-only setting (`dmr.rx-only-lost`); or an edit with no effect. A changed name alone is a warning (`dmr.name-normalized`), since radios truncate names;
5. stores the plan with the entity diff (`added` / `removed` / `changed`, with exact before/after data). The confirmation phrase is `WRITE <n> CODEPLUG CHANGES TO <model>`.

Channel order changes are not applied (QDMR keeps codeplug order) and produce a warning. `scanSkip` is not part of QDMR codeplugs; the worker warns and ignores it.

## Conversion preview (`dmr_convert_preview`)

Exports the source backup as QDMR YAML, runs `encode_profile` for the **target** model with that YAML as the base, decodes the result and compares. Nothing is stored. Mismatches are warnings (`dmr.not-portable`), except a lost receive-only setting, which is always an error. Dropped vendor blocks and differing settings are summarized.

## Tests the worker must ship (`adapters/qdmr/test_qdmr_worker.py`)

They skip only if `dmrconf` or the venv is absent.

- **Golden round trips** on Squawk-authored codeplugs in `tests/fixtures/qdmr/*.yaml`, written fresh for Squawk (do not copy QDMR's examples). Cover radio IDs, group and private contacts, all-call, group lists, DMR and analog channels with tones, RX-only, and zones A and B. For each of `qdmr:gd77`, `qdmr:opengd77`, `qdmr:d878uv`, `qdmr:uv390` and `qdmr:dm1701`:
  - `decode` of the encoded binary → the profile matches the fixture semantics;
  - `encode_profile` with no changes → every entity view is identical, **or** messages list the drift. Record which radios drift;
  - a rename produces exactly one changed entity, except for drift.
- **Lossless merge:** vendor blocks (`anytone`, `extended`) survive an edit byte-for-byte in the entity view.
- **RX-only:** `txMHz: null` → `rxOnly: true` with the TX frequency kept.
- **Hostile YAML:** aliases, a billion-laughs document, deep nesting, oversize input, and unknown tags on mappings → `INVALID_IMAGE`, never a crash or hang.
- **Safety scan:** AST/regex over the worker. No `write`/`write-db`/`--init-codeplug`/`--update-device-clock`/`--auto-enable`/`--ignore-limits` strings, no `shell=True`, no `detect`.
- `read_image` against a nonexistent device → `DEVICE_NOT_FOUND` or `DISCONNECTED` within the timeout. No hardware exists; record that read is untested on hardware.
