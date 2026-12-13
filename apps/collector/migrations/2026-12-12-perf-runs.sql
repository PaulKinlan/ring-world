-- Device and synthetic benchmark runs (`/_/perf-run`, task infra-admin-perf-command-center, #5448).
-- Stores scrubbed `/bench/phone/` and synthetic benchmark summaries for commit-correlated dashboards.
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
