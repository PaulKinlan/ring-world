-- Shared-world expedition traces (#5986; design 22 "Shared worlds"). An author deliberately
-- publishes a short ordered route through cairns they placed in a shared world, ending at a
-- viewpoint or objective, so other explorers can discover and follow it while the author is
-- offline. Only references and closed-vocabulary fields are stored: no movement history, no
-- free text. Marker positions come from the referenced `world_ops` cairn records.
--
-- `rev` is a per-table revision bumped on every change (publish, removal, global hide), so a
-- later delta API can order changes. Reads today return a full moderation-filtered snapshot of
-- a region (bounded by the per-region cap), so removals, hides and expiry always reach clients.

CREATE TABLE IF NOT EXISTS shared_traces (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  ring_key       TEXT    NOT NULL,
  trace_id       TEXT    NOT NULL,
  rs             INTEGER NOT NULL,
  ru             INTEGER NOT NULL,
  author_id      TEXT    NOT NULL,
  author_kind    TEXT    NOT NULL CHECK (author_kind IN ('human', 'agent')),
  markers_json   TEXT    NOT NULL,
  objective_kind TEXT    NOT NULL
                   CHECK (objective_kind IN ('overlook', 'repair', 'water', 'shelter', 'landmark')),
  objective_json TEXT    NOT NULL,
  content_key    TEXT    NOT NULL,
  length_m       REAL    NOT NULL,
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL,
  removed        INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1)),
  hidden         INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  report_count   INTEGER NOT NULL DEFAULT 0,
  rev            INTEGER NOT NULL,
  UNIQUE (ring_key, trace_id)
);

CREATE INDEX IF NOT EXISTS idx_shared_traces_region
  ON shared_traces (ring_key, rs, ru, removed, hidden, expires_at);

CREATE INDEX IF NOT EXISTS idx_shared_traces_author
  ON shared_traces (ring_key, author_id, removed, hidden, expires_at);

CREATE TABLE IF NOT EXISTS shared_trace_reports (
  ring_key    TEXT    NOT NULL,
  trace_id    TEXT    NOT NULL,
  reporter_id TEXT    NOT NULL,
  reason      TEXT    NOT NULL CHECK (reason IN ('offensive', 'spam', 'griefing', 'other')),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (ring_key, trace_id, reporter_id)
);
