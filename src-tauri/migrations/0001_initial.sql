-- Squawk local store, migration 0001 (initial schema).
-- Applied in a single transaction by src-tauri/src/store/migrations.rs; its SHA-256
-- is recorded in schema_migrations and re-checked on every open, so this file must
-- never be edited after release: add a new numbered migration instead.
--
-- Conventions:
--  * Frequencies are INTEGER hertz (no floating point drift). 1 Hz is the finest precision.
--  * CHECK constraints duplicate the core safety rules (defence in depth behind
--    src-tauri/src/profile.rs validation).
--  * profile_revisions, device_backups and audit_log are append-only. Triggers abort
--    UPDATE/DELETE; content hashes are verified on read. Triggers do not stop someone
--    with direct file access, but tampering becomes detectable (checksum / hash chain).
--  * No raw device serial numbers are stored: only a salted fingerprint.

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO meta (key, value) VALUES ('install_salt', lower(hex(randomblob(16))));

CREATE TABLE devices (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  vendor TEXT NOT NULL,
  model TEXT NOT NULL,
  hardware_revision TEXT,
  firmware_version TEXT,
  interface_kind TEXT NOT NULL CHECK (interface_kind IN ('serial', 'usb', 'hid', 'network', 'file', 'simulated')),
  usb_vid INTEGER CHECK (usb_vid IS NULL OR usb_vid BETWEEN 0 AND 65535),
  usb_pid INTEGER CHECK (usb_pid IS NULL OR usb_pid BETWEEN 0 AND 65535),
  serial_fingerprint TEXT CHECK (serial_fingerprint IS NULL OR length(serial_fingerprint) = 64),
  adapter_id TEXT NOT NULL,
  support_level TEXT NOT NULL CHECK (support_level IN ('unsupported', 'unverified', 'upstream-reference', 'experimental', 'squawk-verified')),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE profiles (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  name TEXT NOT NULL,
  head_revision INTEGER NOT NULL CHECK (head_revision >= 1),
  target_radio_model TEXT,
  updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE contacts (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  dmr_id INTEGER NOT NULL CHECK (dmr_id BETWEEN 1 AND 16777215),
  kind TEXT NOT NULL CHECK (kind IN ('group', 'private')),
  PRIMARY KEY (profile_id, id),
  UNIQUE (profile_id, position)
);

CREATE TABLE channels (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  rx_hz INTEGER NOT NULL CHECK (rx_hz > 0 AND rx_hz <= 6000000000),
  -- NULL = receive-only. Never derived from rx_hz.
  tx_hz INTEGER CHECK (tx_hz IS NULL OR (tx_hz > 0 AND tx_hz <= 6000000000)),
  mode TEXT NOT NULL CHECK (mode IN ('FM', 'NFM', 'AM', 'DMR', 'M17')),
  tone_hz REAL CHECK (tone_hz IS NULL OR (tone_hz > 0 AND tone_hz <= 300)),
  color_code INTEGER CHECK (color_code IS NULL OR color_code BETWEEN 0 AND 15),
  time_slot INTEGER CHECK (time_slot IS NULL OR time_slot IN (1, 2)),
  contact_id TEXT,
  source TEXT NOT NULL CHECK (source IN ('manual', 'import', 'agent-draft')),
  CHECK (source <> 'agent-draft' OR tx_hz IS NULL),
  CHECK (mode <> 'DMR' OR (color_code IS NOT NULL AND time_slot IS NOT NULL)),
  PRIMARY KEY (profile_id, id),
  UNIQUE (profile_id, position),
  FOREIGN KEY (profile_id, contact_id) REFERENCES contacts(profile_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE zones (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (profile_id, id),
  UNIQUE (profile_id, position)
);

CREATE TABLE zone_channels (
  profile_id TEXT NOT NULL,
  zone_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  channel_id TEXT NOT NULL,
  PRIMARY KEY (profile_id, zone_id, position),
  UNIQUE (profile_id, zone_id, channel_id),
  FOREIGN KEY (profile_id, zone_id) REFERENCES zones(profile_id, id) ON DELETE CASCADE,
  FOREIGN KEY (profile_id, channel_id) REFERENCES channels(profile_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

-- Immutable snapshots of a profile at a given head revision (canonical JSON + SHA-256).
CREATE TABLE profile_revisions (
  profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  schema_version INTEGER NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  actor TEXT NOT NULL CHECK (actor IN ('user', 'assistant-approved', 'import', 'system')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, revision)
);
CREATE TRIGGER profile_revisions_no_update BEFORE UPDATE ON profile_revisions
BEGIN SELECT RAISE(ABORT, 'profile_revisions are immutable'); END;
CREATE TRIGGER profile_revisions_no_delete BEFORE DELETE ON profile_revisions
BEGIN SELECT RAISE(ABORT, 'profile_revisions are immutable'); END;

-- Unmodified original device images. Never updated, never deleted by the app.
CREATE TABLE device_backups (
  id TEXT PRIMARY KEY,
  device_id TEXT REFERENCES devices(id),
  source TEXT NOT NULL CHECK (source IN ('device-read', 'file-import', 'simulator')),
  adapter_id TEXT NOT NULL,
  adapter_version TEXT NOT NULL,
  upstream_version TEXT,
  vendor TEXT NOT NULL,
  model TEXT NOT NULL,
  firmware_version TEXT,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  image BLOB NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (length(image) = size_bytes)
);
CREATE INDEX device_backups_sha256 ON device_backups(sha256);
CREATE TRIGGER device_backups_no_update BEFORE UPDATE ON device_backups
BEGIN SELECT RAISE(ABORT, 'device_backups are immutable'); END;
CREATE TRIGGER device_backups_no_delete BEFORE DELETE ON device_backups
BEGIN SELECT RAISE(ABORT, 'device_backups are immutable'); END;

-- Append-only, hash-chained operation journal. detail_json must not contain
-- callsigns, contact names, paths or serial numbers (redacted by callers).
CREATE TABLE audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('user', 'assistant', 'system', 'adapter')),
  action TEXT NOT NULL,
  target TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'rejected', 'error')),
  detail_json TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL CHECK (length(prev_hash) = 64),
  entry_hash TEXT NOT NULL UNIQUE CHECK (length(entry_hash) = 64)
);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
