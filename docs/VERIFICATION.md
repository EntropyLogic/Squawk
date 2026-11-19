> **Superseded (2026-11-19).** This is the original starter delivery note. Phase 0 re-ran everything on real toolchains: see [`docs/TEST-MATRIX.md`](TEST-MATRIX.md), [`docs/evidence/phase-0/`](evidence/phase-0/) and [`docs/reports/PHASE-0-REPORT.md`](reports/PHASE-0-REPORT.md). `npm install/check/test/build` and the native Tauri build now pass on macOS arm64.

# Verification report for the delivered starter

**Performed inside the artifact creation environment:**

- Passed: TypeScript syntax parsing using the TypeScript compiler API (11 `.ts`/`.tsx` source and test files; no parse diagnostics). **This is not the same as full typechecking.**
- Passed: all `.json` files parsed; profile schema passed Draft 2020-12 validation and sample profile validation.
- Passed: local domain code, transpiled using TypeScript compiler API, passed runtime tests for normal profile validation, safe no-write default, demo zone creation, receive-only channel creation, rejected prohibited AI commands.
- Passed: Python `unittest` adapter probe test for four optional backends (`chirp`, `qdmr`, `sdrpp`, `ai`), confirming no IO or hardware capability.
- Generated: Tauri icons, including `.png`, `.ico` and `.icns`, from the approved Squawk parrot SVG.

**Not verified here:**

- `npm install` timed out in the execution environment. Therefore `npm run check`, `npm run test`, `npm run build` and live browser/UI rendering are **not certified as passing**. A user/developer must run these on a machine with npm registry access and fix any genuine type/build failures.
- Rust/Cargo were not installed, so native Tauri compilation and app packaging were **not tested**.
- No radio, codeplug, SDR, model or Ollama hardware integration has been performed or tested.

**First Codex session should:**

```bash
npm install
npm run check
npm run test
npm run build
npm run desktop   # after Rust + platform prerequisites
```

Review `docs/prompts/PHASE-0.md` and record test evidence in `docs/TEST-MATRIX.md`. Commit the generated `package-lock.json` and switch CI to `npm ci` after a successful local install.
