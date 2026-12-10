-- M4 shared-world Echo-Stones server sync, optional R2/D1 audio storage, and
-- per-reporter + automatic global moderation (`docs/design/37-mcp-webmcp-and-shared-worlds.md`,
-- Refs #193).
-- Uses Level-5 2,048 m region coordinates (`WORLD_REGION_EDGE_M`), preserves authorship
-- and accessible transcripts, stores content-addressed Opus audio clips (R2 or D1 fallback),
-- and supports idempotent reporting with automatic global hiding at >= 3 distinct reports.

CREATE TABLE IF NOT EXISTS echo_stones (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  ring_key      TEXT    NOT NULL,
  object_id     TEXT    NOT NULL,
  rs            INTEGER NOT NULL,
  ru            INTEGER NOT NULL,
  author_id     TEXT    NOT NULL,
  author_kind   TEXT    NOT NULL CHECK (author_kind IN ('human', 'agent')),
  timbre        TEXT    NOT NULL CHECK (timbre IN ('crystal', 'brass', 'basalt', 'reed')),
  cadence       TEXT    NOT NULL CHECK (cadence IN ('beacon', 'welcome', 'warning', 'wonder', 'farewell', 'mystery')),
  pos_json      TEXT    NOT NULL,
  normal_json   TEXT    NOT NULL,
  audio_key     TEXT,
  transcript    TEXT    NOT NULL,
  created_sim_s REAL    NOT NULL,
  created_at    INTEGER NOT NULL,
  hidden        INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  report_count  INTEGER NOT NULL DEFAULT 0,
  UNIQUE (ring_key, object_id)
);

CREATE INDEX IF NOT EXISTS idx_echo_stones_region
  ON echo_stones (ring_key, rs, ru, hidden, seq);

CREATE INDEX IF NOT EXISTS idx_echo_stones_author
  ON echo_stones (author_id, ring_key, hidden);

CREATE TABLE IF NOT EXISTS echo_stone_audio (
  audio_key    TEXT    PRIMARY KEY,
  content_type TEXT    NOT NULL,
  byte_length  INTEGER NOT NULL,
  r2_key       TEXT,
  blob         BLOB,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS echo_stone_reports (
  ring_key    TEXT    NOT NULL,
  object_id   TEXT    NOT NULL,
  reporter_id TEXT    NOT NULL,
  reason      TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (ring_key, object_id, reporter_id)
);
