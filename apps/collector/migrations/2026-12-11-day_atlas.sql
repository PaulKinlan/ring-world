-- Shared atlas for the Ring of the Day, frozen at midnight UTC (task collector-day-atlas, #4922).
-- Stores per-identity deduplicated sector and notable-feature surveys (zero free text, zero player
-- names), offered postcard image references (R2 or D1 fallback), and immutable frozen daily snapshots.

CREATE TABLE IF NOT EXISTS day_atlas_surveys (
  day_date      TEXT    NOT NULL,
  identity_hash TEXT    NOT NULL,
  sector_id     TEXT    NOT NULL,
  -- 0 denotes a sector-only survey; positive integers (>= 1) denote a verified notable feature id.
  feature_id    INTEGER NOT NULL CHECK (feature_id >= 0),
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (day_date, identity_hash, sector_id, feature_id)
);

CREATE INDEX IF NOT EXISTS idx_day_atlas_surveys_day_sector
  ON day_atlas_surveys (day_date, sector_id, identity_hash);

CREATE INDEX IF NOT EXISTS idx_day_atlas_surveys_day_feature
  ON day_atlas_surveys (day_date, feature_id, sector_id, identity_hash);

CREATE TABLE IF NOT EXISTS day_atlas_postcards (
  day_date      TEXT    NOT NULL,
  postcard_id   TEXT    NOT NULL,
  identity_hash TEXT    NOT NULL,
  content_type  TEXT    NOT NULL CHECK (content_type IN ('image/webp', 'image/jpeg', 'image/png')),
  byte_length   INTEGER NOT NULL CHECK (byte_length > 0),
  width         INTEGER NOT NULL CHECK (width > 0),
  height        INTEGER NOT NULL CHECK (height > 0),
  sector_id     TEXT,
  r2_key        TEXT,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (day_date, postcard_id)
);

CREATE INDEX IF NOT EXISTS idx_day_atlas_postcards_day_created
  ON day_atlas_postcards (day_date, created_at ASC, postcard_id ASC);

CREATE INDEX IF NOT EXISTS idx_day_atlas_postcards_day_identity
  ON day_atlas_postcards (day_date, identity_hash);

CREATE TABLE IF NOT EXISTS day_atlas_postcard_blobs (
  postcard_id   TEXT    PRIMARY KEY,
  content_type  TEXT    NOT NULL CHECK (content_type IN ('image/webp', 'image/jpeg', 'image/png')),
  byte_length   INTEGER NOT NULL CHECK (byte_length > 0),
  r2_key        TEXT,
  blob          BLOB,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS day_atlas_frozen (
  day_date      TEXT    PRIMARY KEY,
  ring_key      TEXT    NOT NULL,
  ring_name     TEXT    NOT NULL,
  ring_kind     TEXT    NOT NULL,
  ring_address  TEXT    NOT NULL,
  frozen_at     INTEGER NOT NULL,
  snapshot_json TEXT    NOT NULL
);
