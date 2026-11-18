-- The Gmail add-on finds sent emails, replies, automatic replies and bounces
-- itself. It reads Gmail in the sender's own account and reports only what it
-- found. No message bodies reach this database.
ALTER TABLE messages ADD COLUMN gmail_thread_id TEXT;

-- Events gain a 'gmail' confidence (found in the sender's Gmail) and a held
-- class: for a request that arrives before the email is known to be sent, the
-- class it would have had. When Gmail later shows the email went out earlier,
-- those requests are given their held class instead of staying previews.
CREATE TABLE events_next (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  link_id TEXT REFERENCES links(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('unverified', 'proxy', 'automated', 'preview', 'provider', 'manual', 'gmail')),
  detail TEXT NOT NULL DEFAULT '',
  dedup_key TEXT UNIQUE NOT NULL,
  held TEXT CHECK (held IS NULL OR held IN ('unverified', 'proxy', 'automated'))
);
INSERT INTO events_next (id,message_id,link_id,kind,occurred_at,confidence,detail,dedup_key)
  SELECT id,message_id,link_id,kind,occurred_at,confidence,detail,dedup_key FROM events;
DROP TABLE events;
ALTER TABLE events_next RENAME TO events;
CREATE INDEX events_message ON events(message_id, occurred_at DESC);

-- Signals in the first 3 minutes after sending are almost always the sender
-- looking at their own sent email, or the recipient's mail server scanning it
-- on arrival. They are flagged and left out of counts. The text matches
-- SENT_WINDOW_REASON in src/index.ts.
UPDATE events SET confidence='automated', detail='Within 3 minutes of sending: usually the sender viewing it, or a scan on delivery.'
  WHERE kind IN ('open','click') AND confidence IN ('unverified','proxy')
  AND occurred_at >= (SELECT sent_at FROM messages m WHERE m.id=events.message_id)
  AND occurred_at < (SELECT sent_at FROM messages m WHERE m.id=events.message_id) + 180000;
