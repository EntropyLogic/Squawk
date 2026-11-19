# CHIRP analog driver integration research

Upstream: https://github.com/kk7ds/chirp (GPLv3 family). See `README.chirpc` for CLI support. Probe import/CLI installation only. Phase 0 decide whether CLI is adequate or a supervised Python worker is necessary. Pin upstream version and map model+firmware support. **No radio reads/writes in this starter.**

Safety: never invoke `chirpc --upload*` without immutable original backup, human-approved hash-bound transaction and readback verification; never pass untrusted user/LLM strings into `shell=True`.
