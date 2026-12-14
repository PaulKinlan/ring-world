# Fix #6138 — Changed Chunk Coordinates on `edits` Shard Notices & Bounded Region Delta Read

## Root causes

1. `apps/collector/src/lib/region-notify.ts` only accepted `{ rs, ru, store, seq, agent }` and emitted `{ type: 'region_changed', rs, ru, stores, seq }` without chunk coordinates for `edits` commits.
2. `apps/collector/src/routes/shared-edits.ts` only supported `GET /_/w/:ringKey/edits/:chunkX/:chunkY/:chunkZ` with no region-level delta lookup, leaving receivers unable to target changed neighbouring 32 m chunks without guessing or unbounded fanout.

## Changes

- `apps/collector/src/lib/region-notify.ts`:
  - Added optional validated `chunk?: RegionChunkCoord` parameter on `notifyRegionChanged` and validated optional `chunk` on `/internal/region-changed` POSTs (`store === 'edits'`, safe integer coordinates within `WORLD_MAX_REGION_COORD`, normalized `-0 -> 0`; returns `400` on invalid chunks or non-`edits` chunk payloads).
  - Deduplicated changed chunks per 250 ms coalescing flush (`chunks: RegionChunkCoord[]`, omitted when empty so existing `ops`/`echo`/chunkless pushes keep exact wire shape), filtered separately for `hideAgents` human-only viewers (agent-only chunks never leak to human-only watchers), and bounded bursts at `MAX_REGION_NOTICE_CHUNKS = 32` (`chunksTruncated: true` on overflow).
- `apps/collector/src/routes/shared-edits.ts`:
  - Passed `result.op.chunk` from `handleEditsPost` to `notifyRegionChanged` on fresh commits.
  - Added bounded region delta read `GET /_/w/:ringKey/edits/region/:rs/:ru?since=<seq>&limit=<n>&hideAgents=1`, validating `rs`/`ru`/`since`/`limit`, clamping `limit` to `[1, 500]`, querying `shared_edit_ops` via `idx_shared_edit_ops_region (ring_key, rs, ru, hidden, seq)`, computing exact `hasMore` in one round trip (`limit + 1`), deduplicating `chunks`, enforcing `hideAgents`, returning `viewerAuthorId` with `Cache-Control: no-store` and `Vary: Cookie`.
- Tests updated/added:
  - `apps/collector/src/lib/region-notify.test.ts`
  - `apps/collector/src/lib/region-notify.worker.test.ts`
  - `apps/collector/src/routes/shared-edits.test.ts`
  - `apps/collector/src/routes/shared-edits.worker.test.ts`

## Verification

- Focused Node & `workerd` tests plus Stage 1 off-GPU checks (`pnpm check --strict --browser=none`) run on final commit before Part-1 audit.
