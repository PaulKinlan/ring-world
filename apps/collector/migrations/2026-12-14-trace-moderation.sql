-- Trace moderation queue integration (#6059): rebuild `player_reports` so `target_kind` allows
-- `'trace'` alongside `'build'`, `'echo-stone'`, and `'name'`, and backfill any existing rows
-- from `shared_trace_reports` into the `/admin/player-reports` queue.

CREATE TABLE player_reports_next (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  target_kind TEXT    NOT NULL CHECK (target_kind IN ('build', 'echo-stone', 'name', 'trace')),
  ring_key    TEXT    NOT NULL,
  target_id   TEXT    NOT NULL,
  reporter_id TEXT    NOT NULL,
  reason      TEXT    NOT NULL CHECK (reason IN ('offensive', 'spam', 'griefing', 'other')),
  note        TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'dismissed', 'removed', 'rolled-back')),
  resolved_at INTEGER,
  resolved_by TEXT,
  UNIQUE (target_kind, ring_key, target_id, reporter_id)
);

INSERT INTO player_reports_next (
  id,
  target_kind,
  ring_key,
  target_id,
  reporter_id,
  reason,
  note,
  created_at,
  status,
  resolved_at,
  resolved_by
)
SELECT
  id,
  target_kind,
  ring_key,
  target_id,
  reporter_id,
  reason,
  note,
  created_at,
  status,
  resolved_at,
  resolved_by
FROM player_reports;

DROP TABLE player_reports;
ALTER TABLE player_reports_next RENAME TO player_reports;

CREATE INDEX IF NOT EXISTS idx_player_reports_status
  ON player_reports (status, target_kind, ring_key, target_id, created_at);

CREATE INDEX IF NOT EXISTS idx_player_reports_created
  ON player_reports (created_at);

INSERT OR IGNORE INTO player_reports (
  target_kind,
  ring_key,
  target_id,
  reporter_id,
  reason,
  note,
  created_at
)
SELECT
  'trace',
  ring_key,
  trace_id,
  reporter_id,
  reason,
  '',
  created_at
FROM shared_trace_reports;
