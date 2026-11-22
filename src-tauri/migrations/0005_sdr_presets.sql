-- Squawk local store, migration 0005 (Phase 4): receiver presets for the Signal lab.
-- Runs in one transaction with foreign_keys OFF; foreign_key_check runs before commit.
-- Never edit after release.

-- A preset is a frequency to listen to with a demodulator. It is receive-only by nature:
-- there is no transmit frequency, offset or power column, and none may be added here.
CREATE TABLE sdr_presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  listen_hz INTEGER NOT NULL CHECK (listen_hz BETWEEN 100000 AND 2200000000),
  mode TEXT NOT NULL CHECK (mode IN ('wfm', 'nfm', 'am')),
  rate_hz INTEGER NOT NULL CHECK (rate_hz IN (960000, 1200000, 1920000, 2400000)),
  gain_db REAL CHECK (gain_db IS NULL OR (gain_db >= 0 AND gain_db <= 60)),
  created_at TEXT NOT NULL
);
CREATE INDEX sdr_presets_by_frequency ON sdr_presets (listen_hz);
