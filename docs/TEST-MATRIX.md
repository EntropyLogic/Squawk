# Test and verification matrix

## Starter tests
- [ ] `npm run check` passes
- [ ] `npm run test` passes
- [ ] `npm run build` passes
- [ ] `python -m unittest discover -s adapters -p 'test_*.py'` passes
- [ ] Tauri native status command works on available supported toolchain
- [ ] UI prominently labels demo/illustrative functionality
- [ ] Assistant cannot write to hardware; only returns typed proposals
- [ ] Browser local backup/export tested and does not claim EEPROM backup

## Radio adapter physical test record template

| Field | Value |
|---|---|
| Adapter + pinned upstream commit | NOT TESTED |
| Model + hardware revision | NOT TESTED |
| Firmware and protocol | NOT TESTED |
| Cable or USB vendor/product | NOT TESTED |
| OS version/architecture | NOT TESTED |
| Read backup SHA-256 | NOT TESTED |
| Encode preserves opaque fields? | NOT TESTED |
| Exact diff preview approved? | NOT TESTED |
| Write + readback result | NOT TESTED |
| Recovery drill | NOT TESTED |
| Operator approval | NOT TESTED |

## SDR receiver test record
Radio/SDR model, antenna, OS, driver, sampling rates, actual signal observation, FFT UI latency, dropped samples, audio output, disconnect/sleep recovery, permission errors, CPU/RAM and attribution.

## AI security/evaluation test record
Model/version/prompt versions, supported action correctness, malformed tool outputs rejected, prompt injection from imported radio data rejected, hallucinated TX parameters rejected, no-op when uncertain, approval re-check on profile revision race, recovery after worker timeout, no physical write on approval cancellation.
