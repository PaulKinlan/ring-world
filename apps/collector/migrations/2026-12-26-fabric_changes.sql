-- Exact edits proposed through Fabric (task fabric-protocol; docs/ops/fabric.md).
-- JSON [{path, old?, new}], or NULL for a suggestion in words.
ALTER TABLE fabric_threads ADD COLUMN changes TEXT;
