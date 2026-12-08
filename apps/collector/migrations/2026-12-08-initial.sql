-- Initial telemetry schema (plan section 10, task collector).
-- Times are milliseconds since the Unix epoch. No IP addresses are stored, and user
-- agents are reduced to browser and major version.

-- Browser reports from the Reporting API: crash, deprecation, intervention,
-- coop, coep and other policy violations.
CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL,
  type TEXT NOT NULL,
  url TEXT,
  user_agent_class TEXT,
  body_json TEXT NOT NULL,
  build TEXT,
  session TEXT
);
CREATE INDEX reports_received_at ON reports (received_at);
CREATE INDEX reports_type ON reports (type, received_at);

-- Errors from obs, grouped by fingerprint (hash of message plus top frames).
CREATE TABLE errors (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  message TEXT NOT NULL,
  stack TEXT,
  build TEXT,
  gen TEXT,
  address TEXT,
  gpu TEXT,
  thread TEXT,
  session TEXT
);
CREATE INDEX errors_last_seen ON errors (last_seen);

CREATE TABLE events (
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
CREATE INDEX events_received_at ON events (received_at);
CREATE INDEX events_session_t ON events (session, t);

-- Sampled spans (all environments).
CREATE TABLE spans (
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
CREATE INDEX spans_session_t0 ON spans (session, t0);
CREATE INDEX spans_received_at ON spans (received_at);

-- Dev and preview only: production sends hist and count to Analytics Engine.
CREATE TABLE hists (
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
CREATE INDEX hists_session_t ON hists (session, t);
CREATE INDEX hists_received_at ON hists (received_at);

CREATE TABLE counts (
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
CREATE INDEX counts_session_t ON counts (session, t);
CREATE INDEX counts_received_at ON counts (received_at);
