-- Squawk local store, migration 0003 (Phase 2): profile schema v3 (DMR).
-- Runs in one transaction with foreign_keys OFF; foreign_key_check runs before commit.
-- Never edit after release.

-- 1. Radio IDs (the operator's own DMR IDs; personal data, never logged).
CREATE TABLE radio_ids (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  dmr_id INTEGER NOT NULL CHECK (dmr_id BETWEEN 1 AND 16777215),
  PRIMARY KEY (profile_id, id),
  UNIQUE (profile_id, position)
);

-- 2. RX group lists and their members.
CREATE TABLE group_lists (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (profile_id, id),
  UNIQUE (profile_id, position)
);

-- 3. Contacts: allow all-call (reserved DMR ID 16777215).
CREATE TABLE contacts_v3 (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  dmr_id INTEGER NOT NULL CHECK (dmr_id BETWEEN 1 AND 16777215),
  kind TEXT NOT NULL CHECK (kind IN ('group', 'private', 'all-call')),
  CHECK (kind <> 'all-call' OR dmr_id = 16777215),
  PRIMARY KEY (profile_id, id),
  UNIQUE (profile_id, position)
);
INSERT INTO contacts_v3 (profile_id, id, position, name, dmr_id, kind) SELECT profile_id, id, position, name, dmr_id, kind FROM contacts;
DROP TABLE contacts;
ALTER TABLE contacts_v3 RENAME TO contacts;

CREATE TABLE group_list_contacts (
  profile_id TEXT NOT NULL,
  group_list_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  contact_id TEXT NOT NULL,
  PRIMARY KEY (profile_id, group_list_id, position),
  UNIQUE (profile_id, group_list_id, contact_id),
  FOREIGN KEY (profile_id, group_list_id) REFERENCES group_lists(profile_id, id) ON DELETE CASCADE,
  FOREIGN KEY (profile_id, contact_id) REFERENCES contacts(profile_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

-- 4. Channels: DMR group list, radio ID, admit criteria (references checked by the core).
ALTER TABLE channels ADD COLUMN group_list_id TEXT;
ALTER TABLE channels ADD COLUMN radio_id TEXT;
ALTER TABLE channels ADD COLUMN admit TEXT CHECK (admit IS NULL OR admit IN ('always', 'channel-free', 'color-code'));

-- 5. Zones: second channel list (B).
CREATE TABLE zone_channels_v3 (
  profile_id TEXT NOT NULL,
  zone_id TEXT NOT NULL,
  side TEXT NOT NULL DEFAULT 'A' CHECK (side IN ('A', 'B')),
  position INTEGER NOT NULL,
  channel_id TEXT NOT NULL,
  PRIMARY KEY (profile_id, zone_id, side, position),
  UNIQUE (profile_id, zone_id, side, channel_id),
  FOREIGN KEY (profile_id, zone_id) REFERENCES zones(profile_id, id) ON DELETE CASCADE,
  FOREIGN KEY (profile_id, channel_id) REFERENCES channels(profile_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
INSERT INTO zone_channels_v3 (profile_id, zone_id, side, position, channel_id) SELECT profile_id, zone_id, 'A', position, channel_id FROM zone_channels;
DROP TABLE zone_channels;
ALTER TABLE zone_channels_v3 RENAME TO zone_channels;

-- 6. Profile default radio ID.
ALTER TABLE profiles ADD COLUMN default_radio_id TEXT;

-- 7. Distinguish "no B list" from "empty B list" for lossless round trips.
ALTER TABLE zones ADD COLUMN has_b INTEGER NOT NULL DEFAULT 0 CHECK (has_b IN (0, 1));
