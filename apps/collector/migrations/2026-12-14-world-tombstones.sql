-- A rollback hides history in place. Append normal, payload-free inverse ops in
-- the same transaction so existing region cursors and worker clients see it.
-- '!' cannot start a submitted client_op_id. Only the latest creation owns
-- the entity: an old rollback must not erase a subsequent replacement.
CREATE TRIGGER world_rollback_tombstone AFTER UPDATE OF hidden ON world_ops
WHEN OLD.hidden = 0 AND NEW.hidden = 1
  AND NEW.action IN ('place', 'stamp', 'publish')
  AND NOT EXISTS (
    SELECT 1 FROM world_ops w
    WHERE w.ring_key = NEW.ring_key AND w.kind = NEW.kind AND w.entity_id = NEW.entity_id
      AND w.action = NEW.action AND w.seq > NEW.seq
  )
BEGIN
  INSERT INTO world_ops (ring_key, rs, ru, kind, action, entity_id, client_op_id,
                         author_id, author_kind, sim_time_s, created_at, payload_json)
  VALUES (NEW.ring_key, NEW.rs, NEW.ru, NEW.kind,
          CASE NEW.kind WHEN 'marking' THEN 'erase' ELSE 'remove' END,
          NEW.entity_id, '!moderation:' || NEW.seq, 'moderation', NEW.author_kind,
          NEW.sim_time_s, unixepoch() * 1000, '{}');
END;
