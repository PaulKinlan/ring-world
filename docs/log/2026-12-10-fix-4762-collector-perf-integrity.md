# Collector Performance & Data Integrity Fixes (`#4762`)

- **Date:** 2026-12-10
- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issue:** Closes `#4762` (`fix(collector): fix O(N²) shared-edits compaction, monotonic snapshot up_to_seq, unbounded admin-activity query & atomic reportEchoStone`)
- **Branch:** `antigravity/fix-4762-collector-perf-integrity`

## Summary of Changes

1. **O(N^2) shared-edits compaction & monotonic `up_to_seq` (`apps/collector/src/shared-edits/store.ts`):**
   - Added `readChunkCompactionState` (comparing `shared_chunk_snapshots.up_to_seq` against ops with `seq > up_to_seq`) so `needsCompaction` only triggers when uncompacted delta ops reach `threshold`, eliminating repeated full-snapshot compaction after the threshold is passed once.
   - Added `WHERE excluded.up_to_seq >= shared_chunk_snapshots.up_to_seq` on `shared_chunk_snapshots` upserts in `compactChunkSnapshot` and re-reads the authoritative winning snapshot row when a concurrent writer wins with a higher `up_to_seq`.
   - Extracted `rowToSnapshotRecord` and reused it across `compactChunkSnapshot` and `queryChunkEdits`.

2. **Bounded `admin-activity` hint queries (`apps/collector/src/routes/admin-activity.ts`):**
   - Added `MAX_ACTIVITY_HINT_ROWS = 500` and SQL `LIMIT ?` to both `editHintRows` and `opHintRows` `payload_json` hint queries.

3. **Atomic `reportEchoStone` (`apps/collector/src/echo-stones/store.ts`):**
   - Replaced the non-atomic read/count/update sequence in `reportEchoStone` with a single correlated `UPDATE echo_stones SET report_count = (...), hidden = CASE WHEN (...) >= ?3 THEN 1 ELSE hidden END WHERE ... RETURNING hidden, report_count`, preventing concurrent reports from decrementing `report_count` or missing auto-hide convergence.

4. **Additive D1 performance indexes (`apps/collector/migrations/2026-12-10-collector-perf-indexes.sql`):**
   - Added 8 `CREATE INDEX IF NOT EXISTS` indexes covering `shared_edit_ops` part ownership & history (`idx_shared_edit_ops_ring_kind_entity`, `idx_shared_edit_ops_hidden_created_seq`, `idx_shared_edit_ops_hidden_ring_created`), `world_ops` history/stats (`idx_world_ops_hidden_created_seq`, `idx_world_ops_hidden_ring_created`), and telemetry tables (`idx_errors_session`, `idx_reports_session`, `idx_events_name_received_at`).

5. **Tests:**
   - `apps/collector/src/shared-edits/shared-edits.test.ts`: verified delta compaction post-snapshot, monotonic `up_to_seq` rejection of stale compactions, and authoritative winning-row return on concurrent race.
   - `apps/collector/src/echo-stones/echo-stones.test.ts`: verified concurrent `Promise.all` `reportEchoStone` convergence without counter regression.
   - `apps/collector/src/routes/admin-activity.test.ts`: verified `LIMIT ?` (`500`) enforcement on both `editHintRows` and `opHintRows`.
   - `apps/collector/src/routes/shared-edits.worker.test.ts`: verified all 8 new D1 indexes apply cleanly via `wrangler d1 migrations apply --local` in `workerd` and `EXPLAIN QUERY PLAN` selects `idx_shared_edit_ops_ring_kind_entity`.

## Verification

- `biome check --write` on the 7 touched TypeScript files: clean (`33ms`).
- `pnpm --filter @arcward/collector typecheck`: passed.
- `pnpm --filter @arcward/collector test:node`: `37/37` test files, `289/289` tests passed in `10.99 s` (including `workerd` E2E migration & query-plan checks).
- `vitest run --repeats 10` on `shared-edits.test.ts`, `echo-stones.test.ts`, and `admin-activity.test.ts`: `3/3` files, `20/20` tests x10 passed in `2.03 s`.
- Repo-wide `pnpm check` on the pushed commit SHA: recorded on the PR comment.
