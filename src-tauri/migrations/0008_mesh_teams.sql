-- Meshtastic teams (ADR-010): one set of channels and radio settings for many radios.
-- The team's keys live only in its kit file (0600, written by the worker); this table holds
-- what the UI shows (names, privacy, radio settings) and which radios were set up.
CREATE TABLE mesh_teams (
  file TEXT PRIMARY KEY CHECK (file GLOB 'team-*.json' AND length(file) <= 64),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  summary_json TEXT NOT NULL CHECK (json_valid(summary_json)),
  created_at TEXT NOT NULL
);

CREATE TABLE mesh_team_members (
  team_file TEXT NOT NULL REFERENCES mesh_teams(file) ON DELETE CASCADE,
  device_id TEXT NOT NULL CHECK (device_id GLOB '!*' AND length(device_id) BETWEEN 2 AND 16),
  long_name TEXT NOT NULL,
  short_name TEXT NOT NULL,
  set_up_at TEXT NOT NULL,
  verified INTEGER NOT NULL CHECK (verified IN (0, 1)),
  PRIMARY KEY (team_file, device_id)
);
