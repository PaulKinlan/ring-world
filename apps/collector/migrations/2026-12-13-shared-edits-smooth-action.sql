-- Additive D1 schema migration widening `shared_edit_ops.action` CHECK constraint to permit
-- literal `'smooth'` dig ops alongside `'carve'`, `'fill'`, `'flatten'`, `'place'`, and `'remove'` (#5823).
-- Rebuilds `shared_edit_ops` safely while preserving existing rows, `AUTOINCREMENT` sequence,
-- `UNIQUE (ring_key, client_op_id)`, and all 6 indexes (`2026-12-09-shared-edits.sql` +
-- `2026-12-10-collector-perf-indexes.sql`).

CREATE TABLE IF NOT EXISTS shared_edit_ops_v2 (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  ring_key     TEXT    NOT NULL,
  chunk_x      INTEGER NOT NULL,
  chunk_y      INTEGER NOT NULL,
  chunk_z      INTEGER NOT NULL,
  rs           INTEGER NOT NULL,
  ru           INTEGER NOT NULL,
  kind         TEXT    NOT NULL CHECK (kind IN ('dig', 'build')),
  action       TEXT    NOT NULL CHECK (action IN ('carve', 'fill', 'flatten', 'smooth', 'place', 'remove')),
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

INSERT INTO shared_edit_ops_v2 (
  seq, ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action,
  entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json
)
SELECT
  seq, ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action,
  entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json
FROM shared_edit_ops;

DROP TABLE shared_edit_ops;
ALTER TABLE shared_edit_ops_v2 RENAME TO shared_edit_ops;

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_chunk
  ON shared_edit_ops (ring_key, chunk_x, chunk_y, chunk_z, hidden, seq);

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_region
  ON shared_edit_ops (ring_key, rs, ru, hidden, seq);

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_author
  ON shared_edit_ops (author_id, ring_key, hidden);

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_ring_kind_entity
  ON shared_edit_ops (ring_key, kind, entity_id, hidden, seq);

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_hidden_created_seq
  ON shared_edit_ops (hidden, created_at DESC, seq DESC);

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_hidden_ring_created
  ON shared_edit_ops (hidden, ring_key, created_at, rs, ru);
