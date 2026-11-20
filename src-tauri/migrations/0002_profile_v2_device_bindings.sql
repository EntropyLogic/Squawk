-- Squawk local store, migration 0002 (Phase 1): profile schema v2, device bindings, write plans.
-- Runs in one transaction with foreign_keys OFF (SQLite table-rebuild procedure); the
-- runner executes PRAGMA foreign_key_check before committing. Never edit after release.

-- 1. Rebuild channels for profile v2: device-neutral squelch, scan skip, memory slot,
--    extended analog modes. v1 tone_hz becomes a transmit CTCSS squelch.
CREATE TABLE channels_v2 (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  rx_hz INTEGER NOT NULL CHECK (rx_hz > 0 AND rx_hz <= 6000000000),
  -- NULL = receive-only. Never derived from rx_hz.
  tx_hz INTEGER CHECK (tx_hz IS NULL OR (tx_hz > 0 AND tx_hz <= 6000000000)),
  mode TEXT NOT NULL CHECK (mode IN ('FM', 'NFM', 'WFM', 'AM', 'NAM', 'USB', 'LSB', 'CW', 'DV', 'DIG', 'DMR', 'M17')),
  tx_sq_type TEXT CHECK (tx_sq_type IS NULL OR tx_sq_type IN ('ctcss', 'dcs')),
  tx_sq_hz REAL,
  tx_sq_code INTEGER,
  tx_sq_pol TEXT CHECK (tx_sq_pol IS NULL OR tx_sq_pol IN ('N', 'I')),
  rx_sq_type TEXT CHECK (rx_sq_type IS NULL OR rx_sq_type IN ('ctcss', 'dcs')),
  rx_sq_hz REAL,
  rx_sq_code INTEGER,
  rx_sq_pol TEXT CHECK (rx_sq_pol IS NULL OR rx_sq_pol IN ('N', 'I')),
  scan_skip INTEGER CHECK (scan_skip IS NULL OR scan_skip IN (0, 1)),
  slot INTEGER CHECK (slot IS NULL OR slot BETWEEN 0 AND 99999),
  color_code INTEGER CHECK (color_code IS NULL OR color_code BETWEEN 0 AND 15),
  time_slot INTEGER CHECK (time_slot IS NULL OR time_slot IN (1, 2)),
  contact_id TEXT,
  source TEXT NOT NULL CHECK (source IN ('manual', 'import', 'agent-draft')),
  CHECK (source <> 'agent-draft' OR tx_hz IS NULL),
  CHECK (mode <> 'DMR' OR (color_code IS NOT NULL AND time_slot IS NOT NULL)),
  CHECK ((tx_sq_type IS NULL AND tx_sq_hz IS NULL AND tx_sq_code IS NULL AND tx_sq_pol IS NULL)
      OR (tx_sq_type = 'ctcss' AND tx_sq_hz > 0 AND tx_sq_hz <= 300 AND tx_sq_code IS NULL AND tx_sq_pol IS NULL)
      OR (tx_sq_type = 'dcs' AND tx_sq_hz IS NULL AND tx_sq_code BETWEEN 0 AND 777 AND tx_sq_pol IS NOT NULL)),
  CHECK ((rx_sq_type IS NULL AND rx_sq_hz IS NULL AND rx_sq_code IS NULL AND rx_sq_pol IS NULL)
      OR (rx_sq_type = 'ctcss' AND rx_sq_hz > 0 AND rx_sq_hz <= 300 AND rx_sq_code IS NULL AND rx_sq_pol IS NULL)
      OR (rx_sq_type = 'dcs' AND rx_sq_hz IS NULL AND rx_sq_code BETWEEN 0 AND 777 AND rx_sq_pol IS NOT NULL)),
  PRIMARY KEY (profile_id, id),
  UNIQUE (profile_id, position),
  UNIQUE (profile_id, slot),
  FOREIGN KEY (profile_id, contact_id) REFERENCES contacts(profile_id, id) DEFERRABLE INITIALLY DEFERRED
);
INSERT INTO channels_v2 (profile_id, id, position, name, rx_hz, tx_hz, mode, tx_sq_type, tx_sq_hz, color_code, time_slot, contact_id, source)
  SELECT profile_id, id, position, name, rx_hz, tx_hz, mode,
         CASE WHEN tone_hz IS NULL THEN NULL ELSE 'ctcss' END, tone_hz,
         color_code, time_slot, contact_id, source
  FROM channels;
DROP TABLE channels;
ALTER TABLE channels_v2 RENAME TO channels;

-- 2. A profile decoded from a radio image stays bound to that immutable backup and model.
--    Write previews are only computed against the bound backup. Append-only.
CREATE TABLE device_bindings (
  profile_id TEXT PRIMARY KEY REFERENCES profiles(id),
  backup_id TEXT NOT NULL REFERENCES device_backups(id),
  model TEXT NOT NULL,
  adapter_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TRIGGER device_bindings_no_update BEFORE UPDATE ON device_bindings
BEGIN SELECT RAISE(ABORT, 'device_bindings are immutable'); END;
CREATE TRIGGER device_bindings_no_delete BEFORE DELETE ON device_bindings
BEGIN SELECT RAISE(ABORT, 'device_bindings are immutable'); END;

-- 3. Write previews: the exact candidate image, its diff and every hash an approval
--    binds to. Append-only. Phase 1 never executes a plan (writes are disabled).
CREATE TABLE write_plans (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  profile_revision INTEGER NOT NULL CHECK (profile_revision >= 1),
  backup_id TEXT NOT NULL REFERENCES device_backups(id),
  base_sha256 TEXT NOT NULL CHECK (length(base_sha256) = 64),
  model TEXT NOT NULL,
  adapter_id TEXT NOT NULL,
  adapter_version TEXT NOT NULL,
  upstream_version TEXT,
  candidate_image BLOB NOT NULL CHECK (length(candidate_image) > 0),
  candidate_sha256 TEXT NOT NULL CHECK (length(candidate_sha256) = 64),
  diff_json TEXT NOT NULL,
  diff_sha256 TEXT NOT NULL CHECK (length(diff_sha256) = 64),
  blocking INTEGER NOT NULL CHECK (blocking IN (0, 1))
);
CREATE TRIGGER write_plans_no_update BEFORE UPDATE ON write_plans
BEGIN SELECT RAISE(ABORT, 'write_plans are immutable'); END;
CREATE TRIGGER write_plans_no_delete BEFORE DELETE ON write_plans
BEGIN SELECT RAISE(ABORT, 'write_plans are immutable'); END;
