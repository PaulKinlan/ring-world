-- Echo stones are immutable records, not ops. An independent regional cursor
-- keeps their creation sequences stable. Cover admin hides and report threshold
-- hides atomically, without exposing transcripts, audio keys or reporter IDs.
CREATE TABLE echo_stone_removals (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ring_key TEXT NOT NULL,
  rs INTEGER NOT NULL,
  ru INTEGER NOT NULL,
  object_id TEXT NOT NULL
);
CREATE INDEX echo_removals_region_seq ON echo_stone_removals (ring_key, rs, ru, seq);

CREATE TRIGGER echo_stone_hidden AFTER UPDATE OF hidden ON echo_stones
WHEN OLD.hidden = 0 AND NEW.hidden = 1
BEGIN
  INSERT INTO echo_stone_removals (ring_key, rs, ru, object_id)
  VALUES (NEW.ring_key, NEW.rs, NEW.ru, NEW.object_id);
END;
