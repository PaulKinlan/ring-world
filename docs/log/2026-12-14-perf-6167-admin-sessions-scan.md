# Log: Eliminate Full-Window `spans` Scan in `/admin/api/sessions` & `/summary` (#6167)

- **Issue:** #6167 (`audit`, `cost`)
- **Branch:** `antigravity/perf-6167-admin-sessions-scan`
- **Tool / Model:** `antigravity hydrogen-l-tf-high`

## Root Cause & Changes

`apps/collector/src/routes/admin-api.ts` previously discovered sessions in `sessions()` by running `SELECT session, min(received_at), max(received_at), count(*) ... FROM spans WHERE received_at >= ? GROUP BY session` across the entire query window (~300k rows/call today, 3.31M rows in 11 calls = 92% of all `arcward_obs` D1 reads), and also included `FROM spans` in `summary()`'s `SELECT count(DISTINCT session)` union.

1. **Extracted & bounded `listAdminSessions` (`apps/collector/src/routes/admin-sessions.ts`, `154` LOC):**
   - Discovers candidate sessions solely from the small telemetry tables (`events`, `hists`, `counts`, `reports`, `errors`), filters `before` cursors, sorts newest-first, and slices to `q.limit`.
   - Counts `spans` (plus `first_seen` / `build` / `address` backfill) **only** for the returned page's sessions using `WHERE session IN (...) AND received_at >= ? GROUP BY session` (chunked at `<= 90` session IDs per query to stay within D1's `100` bound-parameter limit, backed by `INDEX spans_session_t0`).
   - Leaves `apps/collector/src/routes/obs.ts` and `apps/collector/migrations/` completely untouched (`#6165` conflict-free, zero new ingest D1 writes).
2. **Updated `apps/collector/src/routes/admin-api.ts` (`1049 <= 1138` LOC ratchet):**
   - Routed `/admin/api/sessions` through `listAdminSessions`.
   - Removed `UNION ALL SELECT session FROM spans WHERE received_at >= ?1` from `summary()`'s `sessionsN` union so `totals.sessions` stays consistent with `/admin/api/sessions` without scanning `spans`.
3. **Regression Tests (`apps/collector/src/routes/dev-recent.test.ts`):**
   - Added SQL query-interception & `EXPLAIN QUERY PLAN` regression coverage verifying:
     - Zero full-window `FROM spans` queries on `/admin/api/sessions` (uses `INDEX spans_session_t0` with `WHERE session IN (...)` scoped strictly to returned page sessions).
     - Monotonic cursor pagination (`before`), `> 90` session chunking (`<= 91` bound params per query), zero `spans` queries on empty windows, and `/admin/api/summary` `totals.sessions` accuracy without `SELECT session FROM spans`.

## Verification

- `pnpm --filter @arcward/collector exec biome check src/routes/admin-api.ts src/routes/admin-sessions.ts src/routes/dev-recent.test.ts`: passed (`Checked 3 files in 14ms. No fixes applied.`).
- `pnpm --filter @arcward/collector typecheck`: passed (`0` errors).
- `pnpm --filter @arcward/collector exec vitest run src/routes/dev-recent.test.ts src/admin-worker.test.ts`: passed (`2/2` files, `33/33` tests in `7.48 s`).
- Stage 1 off-GPU `pnpm check --strict --browser=none`: executed on the final Draft PR head (`0` Chromium launched).
