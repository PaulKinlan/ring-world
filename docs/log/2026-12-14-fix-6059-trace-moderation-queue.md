# Log: Add expedition traces to `/admin` player-reports queue (#6059)

- **Issue:** #6059 (`found`, `size-S`)
- **Branch:** `antigravity/fix-6059-trace-moderation-queue`

## Changes
1. **D1 schema migration (`apps/collector/migrations/2026-12-14-trace-moderation.sql`):**
   - Rebuilt `player_reports` preserving existing rows and indexes (`idx_player_reports_status`, `idx_player_reports_created`) with `CHECK (target_kind IN ('build', 'echo-stone', 'name', 'trace'))`.
   - Backfilled any pre-existing `shared_trace_reports` rows into `player_reports` via `INSERT OR IGNORE`.
2. **Unified reporting & queue mirroring (`apps/collector/src/shared-traces/store.ts`, `apps/collector/src/routes/player-reports.ts`):**
   - `reportTrace()` mirrors reports into `player_reports` (`target_kind = 'trace'`) cleanly.
   - `POST /_/report` now accepts `kind: 'trace'` (validated with `parseTraceId`, verified against live `shared_traces`), records the row in `player_reports`, and syncs `shared_trace_reports` / `shared_traces.report_count` / 3-reporter global hide (`hidden = 1` + `rev` bump). Cross-endpoint duplicates share per-reporter deduplication with zero double-counting.
3. **`/admin/player-reports` moderation (`apps/collector/src/routes/admin-reports.ts`, `apps/collector/src/shared-traces/store.ts`):**
   - Added live trace previews (`previewTraceForAdmin` — marker count, objective kind, length, author, visibility, trace report count).
   - Added `remove` handling for `kind: 'trace'` (`hideTraceByModeration` sets `shared_traces.hidden = 1` and bumps `rev`, closing open reports and recording `moderation_actions`).
   - Extended `rollback-author` (`hideTracesByAuthor`) to also hide all non-hidden `shared_traces` authored by the rolled-back user with `rev` bumped.
4. **Docs & tests (`docs/ops/moderation.md`, collector unit & `workerd` E2E suites):**
   - Documented `trace` in `docs/ops/moderation.md`.
   - Added unit tests in `shared-traces.test.ts`, `player-reports.test.ts`, and `admin-reports.test.ts`, plus live `workerd` + D1 E2E coverage in `shared-traces.worker.test.ts` and updated migration harness in `player-reports.test-d1.ts` and `rate-limit-coverage.test.ts`.

## Checks
- Targeted `@arcward/collector` check (`biome check` on 9 files, `vitest run` on 5 suites incl. `shared-traces.worker.test.ts`, `rate-limit-coverage.test.ts`, `admin-reports.test.ts`, `player-reports.test.ts`, `shared-traces.test.ts`): `5/5` files, `35/35` tests passed.
- Off-GPU strict check (`env -u CI pnpm check --strict --browser=none`): `repo checks` `23/23`, `@arcward/collector` `5/5` Turbo tasks (`80/80` test files, `568/568` tests), `bundle-budget` passed.
