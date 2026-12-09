# 2026-12-09 — Collector Phase-3 Shared Edits HTTP Routes (`/_/w/:ringKey/edits*` & `/admin/api/world/rollback-edits`)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm worker `contracts`)
**Branch:** `antigravity/feat-collector-shared-edits-routes`

## What I did
Wired the Phase-3 shared-world digging and building D1 store (`apps/collector/src/shared-edits/`) onto live collector Worker HTTP endpoints matching the exact wire contract consumed by `apps/web/src/shared-edits/client.ts` (`?flags=shared-edits`, PR `#2498`):

1. **`apps/collector/src/routes/shared-edits.ts` (new):**
   - `isSharedEditsPath(pathname)`: routes `/_/w/:ringKey/edits` and subpaths without intercepting Phase-1 `/_/w/:ringKey/ops` or `/_/w/:ringKey/region/:rs/:ru`.
   - `POST /_/w/:ringKey/edits`: enforces `application/json` (`415`), `16 KiB` body limit (`413`), ring circumference resolution via `@arcward/ringspec` (bounded 32-entry LRU), default wrap-safe 35 m `spawn-origin` protected zone (`403` `code: 'protected_zone'`), build `remove` ownership (`403` `code: 'forbidden_owner'`), idempotent `clientOpId` retry (`200` `duplicate: true` without burning hourly quota), conflicting `clientOpId` reuse or concurrent UNIQUE race (`409` `code: 'conflict'`), hourly author quotas (`429` `code: 'rate_limited'`), and automatic `compactChunkSnapshot` when a chunk crosses `> 256` ops (`compacted: true`, `snapshotHash`).
   - `GET /_/w/:ringKey/edits/:chunkX/:chunkY/:chunkZ?since=<seq>&limit=<n>&hideAgents=1`: returns `{ ringKey, chunk, since, nextSeq, snapshot, ops }` (`Cache-Control: no-store`), honoring `hideAgents` human sovereignty.
   - `POST /_/w/:ringKey/edits/rollback`: rate-limited (`4 burst + 0.1/s`) ring-scoped author rollback calling `rollbackSharedEditsByAuthor(db, authorId, ringKey)` and invalidating affected chunk snapshots.
   - `POST /admin/api/world/rollback-edits`: 1-action moderator rollback (ring-scoped or global across all rings when `ringKey` is omitted), invalidating affected chunk snapshots.
2. **`apps/collector/src/router.ts` & `apps/collector/src/routes/admin.ts`:**
   - Dispatched `isSharedEditsPath(pathname)` to `handleSharedEdits(request, env)` ahead of `handleWorld`.
   - Wired `/admin/api/world/rollback-edits` inside `handleAdmin` behind existing Cloudflare Access JWT verification (`404` when unauthorized in prod, `X-Robots-Tag: noindex`, `Cache-Control: no-store`).
3. **Tests:**
   - `apps/collector/src/routes/shared-edits.test.ts`: real `node:sqlite` + actual migration SQL covering all HTTP endpoints, status codes (`200`, `201`, `400`, `403`, `405`, `409`, `413`, `415`, `429`), wrap-safe 35 m spawn protection, automatic compaction, ring/global rollback + snapshot invalidation, and prod admin Access gating.
   - `apps/collector/src/routes/shared-edits.worker.test.ts`: live Cloudflare `workerd` + local D1 E2E test covering the full submit -> idempotency -> conflict -> spawn protection -> chunk sync -> `hideAgents` -> self-rollback -> admin rollback lifecycle.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (all 14 checks)
- `pnpm exec biome check apps/collector/src/router.ts apps/collector/src/routes/admin.ts apps/collector/src/routes/shared-edits.ts apps/collector/src/routes/shared-edits.test.ts apps/collector/src/routes/shared-edits.worker.test.ts`: **PASS** (5 files, 0 issues)
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`: **PASS** (0 errors)
- `pnpm --filter @arcward/collector test`: **21/21 files, 192/192 tests PASS** (`4.49 s`, including live `workerd` + D1 E2E `src/routes/shared-edits.worker.test.ts` `641 ms`).

## Unfinished / Follow-ups
- None for Phase-3 HTTP routes; once `#2498` (`?flags=shared-edits`) and this PR land on `main`, web clients on `/w/<ring>?flags=shared-edits` will persist, sync, and roll back dig/build edits end-to-end against D1.
