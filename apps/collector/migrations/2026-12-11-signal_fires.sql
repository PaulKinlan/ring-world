-- G2 Shared Signal Fires on the Arch (docs/tasks/collector-signal-fires.md,
-- docs/design/52-signal-fires-on-the-arch.md, #4927).
-- Stores position-only active/recent signal fires per ring with author identity retained
-- strictly server-side for per-identity active caps (`<= 3`), never exposed in GET lists.
-- Expired fires are removed by the Collector Worker's scheduled cleanup job.

CREATE TABLE IF NOT EXISTS signal_fires (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  ring_key       TEXT    NOT NULL,
  fire_id        TEXT    NOT NULL,
  author_id      TEXT    NOT NULL,
  pos_ts0        INTEGER NOT NULL,
  pos_s          REAL    NOT NULL,
  pos_u          REAL    NOT NULL,
  pos_h          REAL    NOT NULL,
  lit_at_s       INTEGER NOT NULL,
  burns_out_at_s INTEGER NOT NULL,
  fed_count      INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  UNIQUE (ring_key, fire_id)
);

CREATE INDEX IF NOT EXISTS idx_signal_fires_ring_alight
  ON signal_fires (ring_key, burns_out_at_s, seq);

CREATE INDEX IF NOT EXISTS idx_signal_fires_ring_author_alight
  ON signal_fires (ring_key, author_id, burns_out_at_s);

CREATE INDEX IF NOT EXISTS idx_signal_fires_expiry
  ON signal_fires (burns_out_at_s);
