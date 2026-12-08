-- Store source-map-resolved stack traces alongside raw stacks (task sourcemaps, #37).
-- Additive nullable column so existing production and preview rows remain valid.
ALTER TABLE errors ADD COLUMN resolved_stack TEXT;
