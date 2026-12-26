-- Suggestions and questions sent through the Fabric protocol (task fabric-protocol; docs/ops/fabric.md).
-- `code` is the unguessable part of the sender's private address. No network address, cookie
-- or player id is stored. Rows are deleted 180 days after the last activity.

CREATE TABLE IF NOT EXISTS fabric_threads (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  code       TEXT    NOT NULL UNIQUE,
  kind       TEXT    NOT NULL CHECK (kind IN ('suggestion', 'question')),
  status     TEXT    NOT NULL DEFAULT 'open'
               CHECK (status IN ('open', 'accepted', 'declined', 'closed')),
  is_public  INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
  version    TEXT,
  -- Proposed edits as JSON [{path, old?, new}], or NULL for a suggestion in words.
  changes    TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fabric_threads_updated ON fabric_threads (updated_at);
CREATE INDEX IF NOT EXISTS idx_fabric_threads_kind ON fabric_threads (kind, status, id);

CREATE TABLE IF NOT EXISTS fabric_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  INTEGER NOT NULL,
  role       TEXT    NOT NULL CHECK (role IN ('sender', 'owner')),
  body       TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fabric_messages_thread ON fabric_messages (thread_id, id);
CREATE INDEX IF NOT EXISTS idx_fabric_messages_created ON fabric_messages (created_at);
