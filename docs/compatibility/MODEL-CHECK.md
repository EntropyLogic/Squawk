# Wrong-model check (CHIRP radios)

**Why it exists.** In the first supervised hardware test (2026-11-22), the owner's Baofeng BF-F8HP was read with the model set to **Baofeng UV-5R**. The two radios use the same clone protocol, so CHIRP's UV-5R driver downloaded the memory without complaint. Squawk then stored the backup as a UV-5R and built a write plan for it with the UV-5R driver. The firmware string in the image (`N5R340BF8HP-1`) said otherwise. Writing with the wrong driver can apply the wrong model's settings (power levels, band limits, firmware-specific tables), which is exactly what the safety rules forbid ("never silently reuse codeplug settings from a different hardware/firmware variant").

## The rule

The CHIRP worker (`Worker._model_conflict` in `adapters/chirp/chirp_worker.py`) asks every CHIRP driver whether it recognises the image (`match_model`). It reports a conflict only when all of these hold:

1. the chosen model has **its own** detector (not CHIRP's default "no");
2. that detector says **no**;
3. another model says **yes**, and that model is **not a parent driver** of the chosen one. A parent's broad detector is not evidence of a different radio.

If nobody can tell, there is no conflict: many CHIRP drivers have no detector at all.

## What Squawk does with a conflict

| Where | Behaviour |
|---|---|
| Reading a radio | Refused with `WRONG_MODEL`, naming the model the image looks like. The user may deliberately **read it anyway**. That backup is stored and audited (`image.model-override`) but is never writable. |
| Importing an image file | Same as reading. |
| Write preview | Always blocked (`model.mismatch`) for a backup that looks like another model. There is no override. |
| `write_image` | The worker refuses before opening the port. |

## Measured on CHIRP's test images (pin `86e9d31`)

Script: `adapters/chirp/tools/model_check_survey.py`.

| | Count |
|---|---|
| Test images whose own model is known | 378 |
| Image confirmed by its own model's detector | 137 |
| No detector says yes for the image's own model (no check possible) | 208 |
| **Would be wrongly refused under the rule** | **10** (2.6 %) |
| Same-vendor mix-ups tried (each image read "as" every other model of its vendor) | 17,675 |
| Mix-ups caught | 5,038 (28.5 %) |

The 10 radios the rule would wrongly refuse are mostly rebadged twins whose detectors overlap:
- BTECH GMRS-50V2, UV-50X2 G2;
- Baofeng BF-T20, UV-5G Pro;
- Boristone BR-3;
- Retevis RA87, RT87, RT9000D (3 band variants).

For these, "read it anyway" works, but the result is not writable until the rule learns the pair. Each such model needs its own supervised hardware test before Squawk writes it anyway (`policy::WRITE_ALLOWLIST`), so this is the point to review the rule for it.

The check catches less than a third of possible mix-ups, because CHIRP cannot tell many models apart from an image alone. It is one layer among several:
- The model is always the user's explicit choice.
- Writes happen only for allowlisted models.
- Every write first re-reads the radio and requires a byte-for-byte match with the backup the plan was built from.
- Every write ends with a read-back comparison.

## Tests

- `adapters/chirp/test_chirp_worker.py`, class `WriteAndModelCheckTests`: uses a synthetic BF-F8HP image (CHIRP's public UV-5R image with the BF-F8HP firmware string).
- `src-tauri/src/chirp_integration_tests.rs`: `chirp_integration_wrong_model_is_refused_and_an_override_can_never_be_written`.
