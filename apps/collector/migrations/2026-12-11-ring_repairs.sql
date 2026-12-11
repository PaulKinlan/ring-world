-- Shared ring fault repairs (task collector-ring-repairs, #4937, design 55 / idea G5).
-- Authoritative work accumulation across players, rolling per-identity hourly work cap,
-- single permanent completion per fault, and monotonic completion notices for connected players.
-- Zero contributor rankings or rewards stored or exposed.

CREATE TABLE IF NOT EXISTS ring_repair_faults (
  ring_key       TEXT    NOT NULL,
  fault_id       TEXT    NOT NULL,
  work_needed    INTEGER NOT NULL CHECK (work_needed > 0),
  work_done      INTEGER NOT NULL DEFAULT 0 CHECK (work_done >= 0),
  completed      INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
  completed_at   INTEGER,
  completion_seq INTEGER,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (ring_key, fault_id)
);

CREATE INDEX IF NOT EXISTS idx_ring_repair_faults_ring_completed
  ON ring_repair_faults (ring_key, completed, completion_seq);

CREATE TABLE IF NOT EXISTS ring_repair_work_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ring_key      TEXT    NOT NULL,
  fault_id      TEXT    NOT NULL,
  identity_hash TEXT    NOT NULL,
  amount        INTEGER NOT NULL CHECK (amount > 0),
  created_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ring_repair_work_identity_window
  ON ring_repair_work_log (identity_hash, created_at);

CREATE INDEX IF NOT EXISTS idx_ring_repair_work_ring_fault
  ON ring_repair_work_log (ring_key, fault_id, created_at);

CREATE TABLE IF NOT EXISTS ring_repair_notices (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  ring_key     TEXT    NOT NULL,
  fault_id     TEXT    NOT NULL,
  fault_kind   TEXT    NOT NULL,
  completed_at INTEGER NOT NULL,
  UNIQUE (ring_key, fault_id)
);

CREATE INDEX IF NOT EXISTS idx_ring_repair_notices_ring_seq
  ON ring_repair_notices (ring_key, seq ASC);
