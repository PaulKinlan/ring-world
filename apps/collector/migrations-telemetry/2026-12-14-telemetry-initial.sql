-- Standalone schema for a dedicated raw telemetry D1 database (`arcward_telemetry`, #6166).
-- Apply to a freshly created `TELEMETRY_DB` / `TELEMETRY_DB_PREVIEW` database so telemetry writes
-- (`reports`, `errors`, `events`, `spans`, `hists`, `counts`, `perf_runs`) stay isolated from
-- shared-world, moderation, push, and email tables.

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL,
  type TEXT NOT NULL,
  url TEXT,
  user_agent_class TEXT,
  body_json TEXT NOT NULL,
  build TEXT,
  session TEXT
);
CREATE INDEX IF NOT EXISTS reports_received_at ON reports (received_at);
CREATE INDEX IF NOT EXISTS reports_type ON reports (type, received_at);
CREATE INDEX IF NOT EXISTS idx_reports_session ON reports (session, received_at);

CREATE TABLE IF NOT EXISTS errors (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  message TEXT NOT NULL,
  stack TEXT,
  resolved_stack TEXT,
  data_json TEXT,
  build TEXT,
  gen TEXT,
  address TEXT,
  gpu TEXT,
  thread TEXT,
  session TEXT
);
CREATE INDEX IF NOT EXISTS errors_last_seen ON errors (last_seen);
CREATE INDEX IF NOT EXISTS idx_errors_session ON errors (session, last_seen);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL,
  session TEXT NOT NULL,
  thread TEXT NOT NULL,
  name TEXT NOT NULL,
  t REAL NOT NULL,
  data_json TEXT,
  build TEXT,
  address TEXT
);
CREATE INDEX IF NOT EXISTS events_received_at ON events (received_at);
CREATE INDEX IF NOT EXISTS events_session_t ON events (session, t);
CREATE INDEX IF NOT EXISTS idx_events_name_received_at ON events (name, received_at);

CREATE TABLE IF NOT EXISTS spans (
  id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL,
  session TEXT NOT NULL,
  thread TEXT NOT NULL,
  name TEXT NOT NULL,
  t0 REAL NOT NULL,
  dur REAL NOT NULL,
  build TEXT,
  address TEXT
);
CREATE INDEX IF NOT EXISTS spans_session_t0 ON spans (session, t0);
CREATE INDEX IF NOT EXISTS spans_received_at ON spans (received_at);

CREATE TABLE IF NOT EXISTS hists (
  id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL,
  session TEXT NOT NULL,
  thread TEXT NOT NULL,
  name TEXT NOT NULL,
  t REAL NOT NULL,
  count INTEGER NOT NULL,
  p50 REAL NOT NULL,
  p95 REAL NOT NULL,
  p99 REAL NOT NULL,
  max REAL NOT NULL,
  build TEXT,
  gpu TEXT,
  address TEXT
);
CREATE INDEX IF NOT EXISTS hists_session_t ON hists (session, t);
CREATE INDEX IF NOT EXISTS hists_received_at ON hists (received_at);

CREATE TABLE IF NOT EXISTS counts (
  id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL,
  session TEXT NOT NULL,
  thread TEXT NOT NULL,
  name TEXT NOT NULL,
  t REAL NOT NULL,
  value REAL NOT NULL,
  build TEXT,
  address TEXT
);
CREATE INDEX IF NOT EXISTS counts_session_t ON counts (session, t);
CREATE INDEX IF NOT EXISTS counts_received_at ON counts (received_at);

CREATE TABLE IF NOT EXISTS perf_runs (
  id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL,
  build TEXT NOT NULL,
  source TEXT NOT NULL,
  device_class TEXT NOT NULL,
  gpu_vendor TEXT NOT NULL,
  gpu_arch TEXT NOT NULL,
  scene_id TEXT NOT NULL,
  quality TEXT NOT NULL,
  fps_p50 REAL NOT NULL,
  frame_p50_ms REAL NOT NULL,
  frame_p95_ms REAL NOT NULL,
  frame_p99_ms REAL NOT NULL,
  worst_ms REAL NOT NULL,
  over20_ratio REAL NOT NULL,
  cold_boot_ms REAL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS perf_runs_received_at ON perf_runs (received_at);
CREATE INDEX IF NOT EXISTS perf_runs_build_received_at ON perf_runs (build, received_at);
