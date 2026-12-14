# 2026-12-14 — Scheduled 1-year purge of resolved moderation logs (`#5928`)

- **Issue:** `#5928` (`size-S`, `found`)
- **Branch:** `antigravity/feat-5928-scheduled-moderation-purge` (from `origin/main` `7212e6b2e`)
- **Design:** `docs/ops/moderation.md` ("How long reports are kept")

## What changed

1. **Bounded moderation retention (`apps/collector/src/lib/moderation-retention.ts`):**
   - Added `purgeModerationHistory(db, nowMs, opts)` using `MODERATION_RETENTION_MS = 365 * 24 * 60 * 60 * 1000`.
   - Deletes resolved `player_reports` (`status != 'open' AND resolved_at IS NOT NULL AND resolved_at < cutoffMs`) and `moderation_actions` (`created_at < cutoffMs`) in bounded batches (`5,000` rows/batch, max `20` batches/run).
   - Never deletes `open` reports, boundary (`=== cutoffMs`) rows, or `moderation_hidden_names`, and gracefully tolerates missing tables (`no such table`).
2. **Hourly Worker cron (`apps/collector/src/worker.ts`):**
   - Wired `purgeModerationDb(db, 'world', nowMs)` (and `env.OBS_DB_PREVIEW` when distinct) into the `0 * * * *` hourly `scheduled()` handler alongside `purgeExpiredSignalFires` and `purgeRawTelemetry`.
3. **Docs & Tests:**
   - Updated `docs/ops/moderation.md` ("How long reports are kept") without touching "Known gaps".
   - Added `apps/collector/src/lib/moderation-retention.test.ts` (`4/4` tests against in-memory SQLite D1 migrations + `worker.scheduled()`).
