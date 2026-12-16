-- Old rows remain quota history. New writes record the server-computed transition;
-- the trigger applies it and persists its notice in the SAME transaction as the charge.
ALTER TABLE ring_repair_work_log ADD COLUMN client_op_id TEXT;
ALTER TABLE ring_repair_work_log ADD COLUMN expected_work INTEGER;
ALTER TABLE ring_repair_work_log ADD COLUMN work_after INTEGER;
ALTER TABLE ring_repair_work_log ADD COLUMN work_needed INTEGER;
ALTER TABLE ring_repair_work_log ADD COLUMN fault_kind TEXT;
CREATE UNIQUE INDEX ring_repair_once ON ring_repair_work_log(identity_hash, client_op_id)
  WHERE client_op_id IS NOT NULL;

CREATE TRIGGER ring_repair_apply AFTER INSERT ON ring_repair_work_log
WHEN NEW.work_after IS NOT NULL
BEGIN
  INSERT INTO ring_repair_notices (ring_key, fault_id, fault_kind, completed_at)
    SELECT NEW.ring_key, NEW.fault_id, NEW.fault_kind, NEW.created_at
    WHERE NEW.work_after = NEW.work_needed;
  INSERT INTO ring_repair_faults (ring_key, fault_id, work_needed, work_done, completed,
                                 completed_at, completion_seq, updated_at)
    VALUES (NEW.ring_key, NEW.fault_id, NEW.work_needed, NEW.work_after,
            NEW.work_after = NEW.work_needed,
            CASE WHEN NEW.work_after = NEW.work_needed THEN NEW.created_at END,
            (SELECT seq FROM ring_repair_notices WHERE ring_key = NEW.ring_key AND fault_id = NEW.fault_id),
            NEW.created_at)
    ON CONFLICT(ring_key, fault_id) DO UPDATE SET
      work_done = excluded.work_done, completed = excluded.completed,
      completed_at = excluded.completed_at, completion_seq = excluded.completion_seq,
      updated_at = excluded.updated_at;
END;
