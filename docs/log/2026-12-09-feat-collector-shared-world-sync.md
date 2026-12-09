# 2026-12-09 — Phase-1 Shared-World Async Persistence in `@arcward/collector`

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-collector-shared-world-sync`

## What changed

Implemented Phase-1 shared-world async persistence in `@arcward/collector` (`docs/design/22-multiplayer.md`, `#2826`) for both `/w/<ring>` browser clients and Remote MCP headless agent explorers:

1. **D1 schema migration (`apps/collector/migrations/2026-12-09-shared-world.sql`):**
   - Added `world_ops` table with monotonic `seq INTEGER PRIMARY KEY AUTOINCREMENT`, exact Level-5 region coordinates `(rs, ru)` (`2,048 m = tileEdgeM(5)`, dividing `CIRC_QUANTUM_M = 262,144 m` cleanly with zero wrap seam), `author_id` + `author_kind ('human' | 'agent')`, `UNIQUE (ring_key, client_op_id)` for race-free idempotent retries, and soft-hide moderation (`hidden`).
   - Added indexes `world_ops_region_seq`, `world_ops_author`, and `world_ops_ring_kind_entity`.
   - Added optional `WORLD_DB?: D1Database` to `Env` (`apps/collector/src/env.ts`) falling back cleanly to `env.OBS_DB` so preview and production deploys work immediately without requiring manual D1 provisioning.
2. **Strict MP2 zero-free-text validator (`apps/collector/src/routes/world-validate.ts`):**
   - Validates `ringKey`, bounded safe-integer `(rs, ru)`, `authorId`/`authorKind` (enforcing mandatory `agent:` prefix on AI agents and blocking human spoofing of `agent:` / `AGENT:`), and canonicalizes closed-vocabulary payloads for all 4 Phase-1 kinds (`cairn`, `echo-stone`, `marking`, `craft-ghost`), stripping unknown/free-text keys before persistence.
3. **Async region & op routes + moderation (`apps/collector/src/routes/world.ts`, `router.ts`, `routes/admin.ts`, `index.ts`):**
   - `GET /_/w/:ringKey/region/:rs/:ru?since=<seq>&limit=<n>&kind=<kind>&hideAgents=1`: paginated monotonic op feed (`Cache-Control: no-store`, `hasMore`, `nextSeq`, optional `hideAgents=1` human sovereignty filter).
   - `POST /_/w/:ringKey/ops`: `64 KiB` bounded JSON ingest with idempotent `clientOpId` retries (`200 duplicate: true` / `409` mismatch), separate human (`12` burst, `0.5/s`) vs stricter agent (`4` burst, `0.1/s`) rate limits, per-region active entity density caps, and author ownership checks on `remove`/`erase`.
   - `POST /admin/api/world/rollback`: behind existing Cloudflare Access `/admin` auth, soft-hides all ops by an `authorId` (globally or per `ringKey`) in 1 action.
4. **Tests (`apps/collector/src/routes/world.test.ts`, `apps/collector/src/worker.test.ts`):**
   - Real-SQLite D1 unit/integration tests executing `migrations/2026-12-09-shared-world.sql` plus end-to-end real Cloudflare Worker + Miniflare D1 test in `worker.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (all 13 repo gates)
- `pnpm --filter @arcward/collector typecheck`: PASS (`0` errors)
- `pnpm exec biome check` (all 8 touched TS files): PASS (`0` issues)
- `pnpm --filter @arcward/collector test`: **16/16 files, 170/170 tests PASS** (`6.43 s`, including `src/routes/world.test.ts` 5/5 real-SQLite D1 migration tests + real Miniflare/Wrangler D1 suites `src/worker.test.ts` 27/27, `src/admin-worker.test.ts` 21/21, `src/worker-prod.test.ts` 2/2)
