-- Per-trace HMAC only. Legacy reports still hide personally but cannot establish network diversity.
ALTER TABLE shared_trace_reports ADD COLUMN network_hash TEXT;
