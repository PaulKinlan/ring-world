-- Migration source for #7235 (WORLD_DB, or OBS_DB when not split).
CREATE TABLE IF NOT EXISTS blueprints (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  tags TEXT NOT NULL,
  part_count INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner, id)
) WITHOUT ROWID;
