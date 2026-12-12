-- Timed notifications (idea W6, task collector-push-schedule, #4906,
-- docs/design/46-the-ring-keeps-time.md). The server keeps only a push subscription, a
-- time, and the parts of one line of text (a template id and generated names).

CREATE TABLE IF NOT EXISTS push_subscriptions (
  -- SHA-256 of the endpoint, hex.
  id          TEXT    PRIMARY KEY,
  endpoint    TEXT    NOT NULL,
  p256dh      TEXT    NOT NULL,
  auth        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  -- Last time the browser subscribed again; old rows are swept.
  seen_at     INTEGER NOT NULL,
  -- Sends on UTC day `sent_day` (days since 1970): the limit of 3 a day.
  sent_day    INTEGER NOT NULL DEFAULT 0,
  sent_count  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS push_alerts (
  id              TEXT    PRIMARY KEY,
  subscription_id TEXT    NOT NULL,
  at_ms           INTEGER NOT NULL,
  template        TEXT    NOT NULL,
  ring            TEXT    NOT NULL,
  place_kind      TEXT    NOT NULL CHECK (place_kind IN ('camp', 'cairn', 'pin', 'spot', 'named', 'ring')),
  place_name      TEXT,
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_push_alerts_due ON push_alerts (at_ms);
CREATE INDEX IF NOT EXISTS idx_push_alerts_subscription ON push_alerts (subscription_id);
