# Log: Add expedition traces to `/admin` player-reports queue (#6059)

- **Issue:** #6059 (`found`, `size-S`)
- **Branch:** `antigravity/fix-6059-trace-moderation-queue`

## Goal
Bring shared-world expedition traces (`shared_traces`, `/_/w/:ringKey/traces*`) into the `/admin/player-reports` moderation queue alongside `build`, `echo-stone`, and `name`:
1. Rebuild `player_reports` (`apps/collector/migrations/2026-12-14-trace-moderation.sql`) with `'trace'` in the `target_kind` `CHECK` constraint and backfill existing `shared_trace_reports`.
2. Accept `kind: 'trace'` in `POST /_/report`, keep `shared_trace_reports` and `player_reports` synchronized in both directions (`POST /_/w/:ringKey/traces/:traceId/report` and `POST /_/report`), preserving per-reporter instant hide, deduplication, and the 3-reporter global hide rule.
3. Add `'trace'` preview, moderator `remove` (`shared_traces.hidden = 1` + `rev` bump), and `rollback-author` trace hiding in `apps/collector/src/routes/admin-reports.ts` and `apps/collector/src/shared-traces/store.ts`.

## Work in progress
- Starter log opened; implementing migration, store helpers, route wiring, and unit/E2E tests next.
