-- Squawk local store, migration 0004 (Phase 3): repeater lists from sources the user chose.
-- Runs in one transaction with foreign_keys OFF; foreign_key_check runs before commit.
-- Never edit after release.

-- A source is a file the user imported or an https address the user added. Squawk ships no
-- repeater data and no preconfigured online source. `licence_note` is what the user recorded
-- about their right to use the data (for example "RepeaterBook export, personal use").
CREATE TABLE repeater_sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind TEXT NOT NULL CHECK (kind IN ('file', 'url')),
  origin TEXT NOT NULL CHECK (length(origin) BETWEEN 1 AND 500),
  licence_note TEXT NOT NULL CHECK (length(licence_note) BETWEEN 1 AND 300),
  created_at TEXT NOT NULL,
  imported_at TEXT,
  content_sha256 TEXT,
  content_bytes INTEGER,
  format TEXT,
  record_count INTEGER NOT NULL DEFAULT 0 CHECK (record_count >= 0)
);

-- One repeater as the source listed it. output_hz is what a receiver listens to; input_hz and
-- the access tone are kept for reference only (Squawk never turns them into transmit settings).
CREATE TABLE repeaters (
  source_id TEXT NOT NULL REFERENCES repeater_sources(id) ON DELETE CASCADE,
  row INTEGER NOT NULL CHECK (row >= 1),
  name TEXT NOT NULL,
  callsign TEXT,
  location TEXT,
  output_hz INTEGER NOT NULL CHECK (output_hz > 0 AND output_hz <= 6000000000),
  input_hz INTEGER CHECK (input_hz IS NULL OR (input_hz > 0 AND input_hz <= 6000000000)),
  access_tone_hz REAL,
  output_tone_hz REAL,
  dcs_code INTEGER,
  mode TEXT NOT NULL,
  comment TEXT,
  PRIMARY KEY (source_id, row)
);
CREATE INDEX repeaters_output ON repeaters (output_hz);
