-- Player reports and moderation (task launch-player-reports, #5898; design 22 "Moderation of
-- shared worlds"; docs/ops/moderation.md).
--
-- A player reports a shared build (`shared_edit_ops` entity), an echo stone (`echo_stones`
-- object) or a name shown to other people (today: a typed ring name in the public shared-world
-- directory). Moderators review the queue in /admin and dismiss, remove the thing, or roll back
-- its author. The reporter is the anonymous server-issued player id (or agent id) from the
-- signed session, never a value from the request body, and no other personal data is stored.

CREATE TABLE IF NOT EXISTS player_reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  target_kind TEXT    NOT NULL CHECK (target_kind IN ('build', 'echo-stone', 'name')),
  ring_key    TEXT    NOT NULL,
  target_id   TEXT    NOT NULL,
  reporter_id TEXT    NOT NULL,
  reason      TEXT    NOT NULL CHECK (reason IN ('offensive', 'spam', 'griefing', 'other')),
  note        TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'dismissed', 'removed', 'rolled-back')),
  resolved_at INTEGER,
  resolved_by TEXT,
  -- One report per reporter per thing: a repeat is a duplicate, not a second vote.
  UNIQUE (target_kind, ring_key, target_id, reporter_id)
);

CREATE INDEX IF NOT EXISTS idx_player_reports_status
  ON player_reports (status, target_kind, ring_key, target_id, created_at);

CREATE INDEX IF NOT EXISTS idx_player_reports_created
  ON player_reports (created_at);

-- Every moderator action, with who acted (the Cloudflare Access email or service token id).
CREATE TABLE IF NOT EXISTS moderation_actions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  action      TEXT    NOT NULL CHECK (action IN ('dismiss', 'remove', 'rollback-author')),
  target_kind TEXT    NOT NULL,
  ring_key    TEXT    NOT NULL,
  target_id   TEXT    NOT NULL,
  author_id   TEXT,
  actor       TEXT    NOT NULL,
  detail_json TEXT    NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_moderation_actions_created
  ON moderation_actions (created_at);

-- Names a moderator removed. Public lists (the shared-world directory) leave these out.
CREATE TABLE IF NOT EXISTS moderation_hidden_names (
  ring_key  TEXT    NOT NULL,
  name      TEXT    NOT NULL,
  hidden_at INTEGER NOT NULL,
  hidden_by TEXT    NOT NULL,
  PRIMARY KEY (ring_key, name)
);
