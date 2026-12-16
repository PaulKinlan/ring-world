-- Per-stone HMAC only. Legacy reports still hide personally but cannot establish network diversity.
ALTER TABLE echo_stone_reports ADD COLUMN network_hash TEXT;
