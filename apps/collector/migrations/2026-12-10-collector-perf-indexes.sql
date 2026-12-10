-- Additive D1 performance indexes for shared-edits part ownership lookups, admin-activity
-- & shared-directory queries, session detail telemetry lookups, and LOAF slow queries (Closes #4762).

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_ring_kind_entity
  ON shared_edit_ops (ring_key, kind, entity_id, hidden, seq);

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_hidden_created_seq
  ON shared_edit_ops (hidden, created_at DESC, seq DESC);

CREATE INDEX IF NOT EXISTS idx_world_ops_hidden_created_seq
  ON world_ops (hidden, created_at DESC, seq DESC);

CREATE INDEX IF NOT EXISTS idx_shared_edit_ops_hidden_ring_created
  ON shared_edit_ops (hidden, ring_key, created_at, rs, ru);

CREATE INDEX IF NOT EXISTS idx_world_ops_hidden_ring_created
  ON world_ops (hidden, ring_key, created_at, rs, ru);

CREATE INDEX IF NOT EXISTS idx_errors_session
  ON errors (session, last_seen);

CREATE INDEX IF NOT EXISTS idx_reports_session
  ON reports (session, received_at);

CREATE INDEX IF NOT EXISTS idx_events_name_received_at
  ON events (name, received_at);
