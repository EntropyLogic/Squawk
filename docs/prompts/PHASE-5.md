# CODEX BRIEF — PHASE 5: Community & full platform polish

**Prerequisite:** at least one verified analog, one verified DMR and one verified SDR path. **Objective:** contributor-friendly, secure public open-source project.

1. Build Compatibility Lab driven by actual reproducible evidence: model/hardware revision/firmware/interface/OS/adapter commit, backup/read/write/readback/recovery status and test author, with transparent trust states.
2. Define versioned adapter SDK and sample mock driver, validator and documented test harness. Contributors can run compatibility fixtures without possessing every physical radio, but cannot claim physical verification without evidence.
3. Add PR templates, CI matrix for macOS/Windows/Linux, pinned dependencies and SBOM, changelog, code signing/notarization strategy, reproducible-ish builds where practical, accessibility tests and installation guides.
4. Write migration/import/export docs and user onboarding. Ensure profiles are portable, no silent data loss, and backups have restoration instructions.
5. Add optional signed extensions only with a permission model, developer documentation, clear installation trust and privilege isolation. No arbitrary plugins granted USB/network by default.
6. Explore approved repeater data APIs and optional APRS/Hamlib/M17 features as separate specs; do not expand scope without acceptance criteria.

**Acceptance:** one outside contributor can follow docs and submit a mock/tested driver adapter, CI passes and can package installers, security/licensing disclosures are complete, compatibility dashboard makes no untested claims, safety gates remain intact.

Branch `phase-5-community`.
