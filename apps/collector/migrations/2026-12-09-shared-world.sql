-- Phase-1 shared-world async op log & moderation (docs/design/22-multiplayer.md).
-- One canonical shared world per ring_key; regions are aligned to exact Level-5 terrain tiles
-- (2,048 m = tileEdgeM(5), dividing CIRC_QUANTUM_M = 262,144 m cleanly with zero wrap seam).
-- Every op records author_id, author_kind ('human' | 'agent'), and client_op_id for idempotent
-- retries, monotonic ordering, and 1-action moderator rollback-by-author.

CREATE TABLE world_ops (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ring_key TEXT NOT NULL,
  rs INTEGER NOT NULL,
  ru INTEGER NOT NULL,
  kind TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  client_op_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  author_kind TEXT NOT NULL,
  sim_time_s REAL NOT NULL,
  created_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  UNIQUE (ring_key, client_op_id)
);

CREATE INDEX world_ops_region_seq ON world_ops (ring_key, rs, ru, seq);
CREATE INDEX world_ops_author ON world_ops (author_id, created_at);
CREATE INDEX world_ops_ring_kind_entity ON world_ops (ring_key, kind, entity_id, seq);
