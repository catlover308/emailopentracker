PRAGMA foreign_keys = ON;

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  recipient TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('gmail', 'smtp2go')),
  status TEXT NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared', 'active', 'replied', 'archived')),
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  follow_up_at INTEGER,
  pixel_token TEXT UNIQUE NOT NULL,
  unsubscribe_token TEXT UNIQUE NOT NULL,
  provider_id TEXT,
  tracking_enabled INTEGER NOT NULL DEFAULT 1,
  UNIQUE(provider_id, recipient)
);
CREATE INDEX messages_created ON messages(created_at DESC);
CREATE INDEX messages_owner ON messages(owner, created_at DESC);

CREATE TABLE links (
  id TEXT PRIMARY KEY,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  label TEXT NOT NULL,
  destination TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(message_id, destination, label)
);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  link_id TEXT REFERENCES links(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('unverified', 'proxy', 'automated', 'preview', 'provider', 'manual')),
  detail TEXT NOT NULL DEFAULT '',
  dedup_key TEXT UNIQUE NOT NULL
);
CREATE INDEX events_message ON events(message_id, occurred_at DESC);

CREATE TABLE suppressions (
  recipient TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
