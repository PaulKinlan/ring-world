-- Trusted, server-provisioned square parcels. tiles = verified ring circumference / 64.
-- No public edit payload grants land rights. Editors are verified player IDs, not aliases.
CREATE TABLE land_claims (
  id INTEGER PRIMARY KEY,
  ring_key TEXT NOT NULL,
  tiles INTEGER NOT NULL CHECK (tiles > 0),
  ts0 INTEGER NOT NULL,
  s REAL NOT NULL CHECK (s >= 0 AND s < 64),
  u REAL NOT NULL,
  half_m REAL NOT NULL CHECK (half_m > 0 AND half_m <= 32),
  owner_id TEXT NOT NULL,
  editors TEXT NOT NULL DEFAULT '[]' CHECK (json_type(editors) = 'array'),
  expires_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX land_claims_by_ring ON land_claims(ring_key, u);

-- One guard for HTTP, MCP and delegated ops. Keep the check in the insert transaction:
-- a concurrent grant/revocation or re-placement cannot race a separate pre-read.
-- RAISE(IGNORE) follows the existing INSERT RETURNING no-row forbidden_owner path.
CREATE TRIGGER shared_edit_land_guard BEFORE INSERT ON shared_edit_ops
WHEN EXISTS (
  WITH sites(payload) AS (
    SELECT NEW.payload_json WHERE NEW.action != 'remove'
    UNION ALL
    SELECT payload_json FROM shared_edit_ops WHERE seq = (
      SELECT seq FROM shared_edit_ops
      WHERE NEW.kind = 'build' AND ring_key = NEW.ring_key AND kind = 'build'
        AND entity_id = NEW.entity_id AND hidden = 0 ORDER BY seq DESC LIMIT 1
    ) AND action = 'place'
  ),
  -- Only the server-attributed agent:<owner>:<slot> inherits the owner's rights.
  actor(player) AS (
    SELECT CASE WHEN NEW.author_kind = 'agent' AND NEW.author_id GLOB 'agent:*:*'
      THEN substr(NEW.author_id, 7, instr(substr(NEW.author_id, 7), ':') - 1)
      ELSE NEW.author_id END
  ),
  distances AS (
    SELECT abs(((json_extract(payload,'$.pos.ts0') - ts0) % tiles) * 64
               + (json_extract(payload,'$.pos.s') - s)) AS ds,
           abs(json_extract(payload,'$.pos.u') - u) AS du,
           tiles * 64 AS circumference, half_m, json_extract(payload,'$.radiusM') AS radius
    FROM sites CROSS JOIN land_claims CROSS JOIN actor
    WHERE ring_key = NEW.ring_key AND expires_ms > NEW.created_at
      -- 32 m half-width plus at most a 3 m brush.
      AND u BETWEEN json_extract(payload,'$.pos.u') - 35 AND json_extract(payload,'$.pos.u') + 35
      AND owner_id != player AND NOT EXISTS (SELECT 1 FROM json_each(editors) WHERE value = player)
  ),
  -- SQLite % truncates fractions. Preserve sub-metre distances even for noncanonical s.
  wrapped AS (
    SELECT ds - CAST(ds / circumference AS INTEGER) * circumference AS rem,
           circumference, du, half_m, radius FROM distances
  ),
  gaps AS (
    SELECT max(0, min(rem, circumference - rem) - half_m) AS dx,
           max(0, du - half_m) AS dy, radius FROM wrapped
  )
  SELECT 1 FROM gaps WHERE CASE WHEN NEW.kind = 'dig' THEN dx*dx + dy*dy <= radius*radius
    ELSE dx <= 1 AND dy <= 1 END -- whole 2 m building cell, including its boundary
)
BEGIN
  SELECT RAISE(IGNORE);
END;
