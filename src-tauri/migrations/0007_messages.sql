-- Squawk Messages (ADR-009): conversations through Meshtastic nodes, local only.
-- Channel keys are never stored. Positions are not stored.

CREATE TABLE mesh_devices (
  id TEXT PRIMARY KEY CHECK (id GLOB '!*' AND length(id) BETWEEN 2 AND 16),
  node_num INTEGER NOT NULL,
  long_name TEXT, short_name TEXT, hw_model TEXT, firmware TEXT,
  transport TEXT NOT NULL CHECK (transport IN ('serial', 'simulator', 'tcp', 'ble')),
  first_seen TEXT NOT NULL,
  last_connected TEXT NOT NULL
);

CREATE TABLE mesh_nodes (
  device_id TEXT NOT NULL REFERENCES mesh_devices(id) ON DELETE CASCADE,
  node_num INTEGER NOT NULL,
  long_name TEXT, short_name TEXT, hw_model TEXT,
  last_heard INTEGER, snr REAL, hops_away INTEGER,
  has_public_key INTEGER NOT NULL DEFAULT 0,
  alias TEXT CHECK (alias IS NULL OR length(alias) BETWEEN 1 AND 40),
  PRIMARY KEY (device_id, node_num)
);

CREATE TABLE mesh_channels (
  device_id TEXT NOT NULL REFERENCES mesh_devices(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL CHECK (idx BETWEEN 0 AND 7),
  role TEXT NOT NULL CHECK (role IN ('PRIMARY', 'SECONDARY', 'DISABLED')),
  name TEXT NOT NULL,
  privacy TEXT CHECK (privacy IS NULL OR privacy IN ('public', 'private', 'unencrypted')),
  PRIMARY KEY (device_id, idx)
);

CREATE TABLE mesh_conversations (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES mesh_devices(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('direct', 'group')),
  peer_num INTEGER,
  channel_index INTEGER CHECK (channel_index IS NULL OR channel_index BETWEEN 0 AND 7),
  -- A group is a channel slot *and* its name: slots can be reused for another group.
  channel_name TEXT,
  last_at TEXT,
  unread INTEGER NOT NULL DEFAULT 0 CHECK (unread >= 0),
  draft TEXT CHECK (draft IS NULL OR length(draft) <= 2000),
  CHECK ((kind = 'direct' AND peer_num IS NOT NULL) OR (kind = 'group' AND channel_index IS NOT NULL AND channel_name IS NOT NULL))
);
CREATE UNIQUE INDEX mesh_conversations_direct ON mesh_conversations (device_id, peer_num) WHERE kind = 'direct';
CREATE UNIQUE INDEX mesh_conversations_group ON mesh_conversations (device_id, channel_index, channel_name) WHERE kind = 'group';

CREATE TABLE mesh_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES mesh_conversations(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  packet_id INTEGER,
  from_num INTEGER NOT NULL,
  to_num INTEGER NOT NULL,
  channel_index INTEGER NOT NULL CHECK (channel_index BETWEEN 0 AND 7),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 1000),
  created_at TEXT NOT NULL,
  rx_time INTEGER,
  -- received: incoming. queued: written while disconnected, NOT sent. sending: handed to the node.
  -- mesh: a broadcast a neighbour was heard relaying. relayed: a direct message relayed, the
  -- recipient has not confirmed. delivered: the recipient's node acknowledged it.
  -- failed: the mesh reported an error. unconfirmed: the node disconnected before any answer.
  status TEXT NOT NULL CHECK (status IN ('received', 'queued', 'sending', 'mesh', 'relayed', 'delivered', 'failed', 'unconfirmed')),
  status_detail TEXT,
  proof TEXT CHECK (proof IS NULL OR proof = 'pki'),
  hops INTEGER, snr REAL,
  via_mqtt INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  CHECK ((direction = 'in') = (status = 'received'))
);
-- The same packet heard through two relays is one message.
CREATE UNIQUE INDEX mesh_messages_dedupe ON mesh_messages (device_id, from_num, packet_id) WHERE direction = 'in' AND packet_id IS NOT NULL;
CREATE INDEX mesh_messages_conversation ON mesh_messages (conversation_id, created_at);
CREATE INDEX mesh_messages_packet ON mesh_messages (device_id, packet_id) WHERE direction = 'out';
