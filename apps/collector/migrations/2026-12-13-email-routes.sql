-- Inbound email for arcward.app (decision 2026-12-13-inbound-email-routing, docs/ops/email.md).
-- Cloudflare Email Routing sends every address on the zone to this Worker's `email()`
-- handler; these rows say where each address forwards. Set from /admin/email. Destinations
-- are never committed to the repo: they live only in this table.
CREATE TABLE IF NOT EXISTS email_routes (
  address TEXT PRIMARY KEY,
  destination TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);

-- Short delivery log for /admin/email: no bodies, no subjects, sender domain only.
-- Pruned to the newest 200 rows on every insert.
CREATE TABLE IF NOT EXISTS email_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at INTEGER NOT NULL,
  recipient TEXT NOT NULL,
  sender_domain TEXT NOT NULL,
  size INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS email_log_received ON email_log (received_at DESC);
