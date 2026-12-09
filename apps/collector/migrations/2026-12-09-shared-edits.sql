-- Phase-3 authoritative shared-world digging and building op-log + chunk snapshots
-- (`docs/design/37-mcp-webmcp-and-shared-worlds.md`).
-- Aligns 32 m volume chunks cleanly inside Level-5 (2,048 m = 64 x 64 chunks) regions,
-- enforces idempotent (ring_key, client_op_id) retries, preserves authorship for
-- 1-action moderator rollback, and stores chunk compaction + optional R2 offload metadata.

CREATE TABLE IF NOT EXISTS shared_edit_ops (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  ring_key     TEXT    NOT NULL,
  chunk_x      INTEGER NOT NULL,
  chunk_y      INTEGER NOT NULL,
  chunk_z      INTEGER NOT NULL,
  rs           INTEGER NOT NULL,
  ru           INTEGER NOT NULL,
  kind         TEXT    NOT NULL CHECK (kind IN ('dig', 'build')),
  action       TEXT    NOT NULL CHECK (action IN ('carve', 'fill', 'flatten', 'place', 'remove')),
  entity_id    TEXT    NOT NULL,
  client_op_id TEXT    NOT NULL,
  author_id    TEXT    NOT NULL,
  author_kind  TEXT    NOT NULL CHECK (author_kind IN ('human', 'agent')),
  sim_time_s   REAL    NOT NULL,
  created_at   INTEGER NOT NULL,
  hidden       INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  payload_json TEXT    NOT NULL,
  UNIQUE (ring_key, client_op_id)
);

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_chunk
  ON shared_edit_ops (ring_key, chunk_x, chunk_y, chunk_z, hidden, seq);

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_region
  ON shared_edit_ops (ring_key, rs, ru, hidden, seq);

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_author
  ON shared_edit_ops (author_id, ring_key, hidden);

CREATE TABLE IF NOT EXISTS shared_chunk_snapshots (
  ring_key      TEXT    NOT NULL,
  chunk_x       INTEGER NOT NULL,
  chunk_y       INTEGER NOT NULL,
  chunk_z       INTEGER NOT NULL,
  up_to_seq     INTEGER NOT NULL,
  op_count      INTEGER NOT NULL,
  snapshot_hash TEXT    NOT NULL,
  r2_key        TEXT,
  payload_json  TEXT    NOT NULL,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (ring_key, chunk_x, chunk_y, chunk_z)
);
