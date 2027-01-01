-- Batch quality at flush time. Older windows have no recorded tier.
ALTER TABLE hists ADD COLUMN quality TEXT;
