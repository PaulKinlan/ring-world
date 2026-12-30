-- Rolling hour of Fabric write attempts. No thread, message or player identifier.
CREATE TABLE IF NOT EXISTS fabric_quota (
  network_hash TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fabric_quota_network ON fabric_quota(network_hash, attempted_at);
CREATE INDEX IF NOT EXISTS idx_fabric_quota_expiry ON fabric_quota(attempted_at);
CREATE INDEX IF NOT EXISTS idx_fabric_threads_created ON fabric_threads(kind, created_at);
CREATE INDEX IF NOT EXISTS idx_fabric_threads_open ON fabric_threads(updated_at) WHERE status = 'open';
