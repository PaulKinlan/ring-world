# 2026-12-09 — Multiplayer Phase-3 Authoritative Shared Edits (`dig` & `build` D1 Store, Compaction & Rollback)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-collector-shared-edits`

## What changed

Implemented the **Phase-3 Authoritative Shared-World Digging & Building** validation, D1 op-log, chunk snapshot compaction, and 1-action rollback layer (`docs/design/37-mcp-webmcp-and-shared-worlds.md`, `#3078`) strictly inside `apps/collector/migrations/2026-12-09-shared-edits.sql` and `apps/collector/src/shared-edits/**` (100% file-disjoint from Remote MCP PR #2448 and Presence DO PR #2468; zero `router.ts`, `wrangler.jsonc`, `core`, or lockfile edits):

1. **D1 Schema (`apps/collector/migrations/2026-12-09-shared-edits.sql`):**
   - `shared_edit_ops` aligned to 32 m volume chunks (`chunk_x, chunk_y, chunk_z`) inside Level-5 (`2,048 m`) `(rs, ru)` regions with `UNIQUE (ring_key, client_op_id)`, `author_id` + `author_kind`, soft-delete `hidden`, and 3 indexes.
   - `shared_chunk_snapshots` storing compacted per-chunk `up_to_seq`, `op_count`, FNV-1a `snapshot_hash`, nullable `r2_key` offload metadata, and canonical payload.
2. **Authoritative Validator (`apps/collector/src/shared-edits/validate.ts`):**
   - Enforces dig brush radius `0.2..3.0 m` (`SHARED_EDIT_MAX_DIG_RADIUS_M = 3.0`), closed building part & material catalogs (zero free text), mandatory `agent:<provider>:<slug>` anti-spoofing, and wrap-safe `35 m` protected spawn/landmark zone enforcement (`checkProtectedZones` via `deltaPosS` across `s = 0 / C`).
3. **Store, Quotas, Compaction & Rollback (`apps/collector/src/shared-edits/store.ts`):**
   - `HourlyEditRateLimiter`: sliding 1-hour buckets (`256 ops/hr` human, `128 ops/hr` agent).
   - `submitSharedEditOp()`: protected-zone rejection (`403`), idempotent `client_op_id` deduplication (`duplicate: true` / `409` mismatch), build `remove` ownership enforcement (`403`), and `> 256` ops/chunk `needsCompaction` trigger.
   - `compactChunkSnapshot()` & `queryChunkEdits()`: deterministic snapshot + incremental delta queries honoring `hideAgents`.
   - `rollbackSharedEditsByAuthor()`: 1-action moderator rollback hiding all ops by an author and invalidating affected chunk snapshots so chunks recompute cleanly from surviving non-hidden ops.
4. **Tests (`apps/collector/src/shared-edits/shared-edits.test.ts`):**
   - Real-SQLite D1 migration + end-to-end tests pinning every safety, quota, compaction, and rollback invariant.

## Verification

- `node tools/check/src/cli.ts`: PASS (all 14 checks)
- `pnpm exec biome check apps/collector/src/shared-edits`: PASS (`3` files, `0` issues)
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`: PASS (`0` errors)
- `pnpm --filter @arcward/collector exec vitest run src/shared-edits/shared-edits.test.ts`: PASS (`1/1` file, `3/3` tests, `19 ms`)
- `pnpm --filter @arcward/collector exec vitest run src/worker.test.ts`: PASS (`1/1` file, `27/27` tests, `2.49 s` — verifies `wrangler d1 migrations apply` with `2026-12-09-shared-edits.sql`)
