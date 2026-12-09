# 2026-12-09 — Shared-Worlds Activity Directory (`/_/w/directory`) & Admin Multiplayer Health Summary (`/admin/api/world/summary`)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm worker `contracts`)
**Branch:** `antigravity/feat-collector-shared-directory`

## What I did
Added privacy-safe public shared-worlds discovery and authenticated admin multiplayer health observability in `apps/collector`, strictly isolated to `apps/collector/src/{router.ts,routes/admin.ts,routes/shared-directory.ts,routes/shared-directory.test.ts}` and this log (zero edits to `mcp/`, `presence-do/`, `shared-edits/`, `wrangler.jsonc`, `worker.test.ts`, `packages/core`, or `pnpm-lock.yaml`):

1. **`GET /_/w/directory?limit=<n>` (`apps/collector/src/routes/shared-directory.ts` + `router.ts`):**
   - Read-only public directory querying D1 `world_ops` and `shared_edit_ops` (`hidden = 0`) to list the most recently active `/w/<ring>` shared worlds (`ringKey`, `worldOpCount`, `editOpCount`, union-deduplicated `regionCount`, `lastActivityMs`, `hasAgentActivity`).
   - Strictly aggregate counts only (`ZERO` author IDs, IPs, or PII), graceful empty list when DB is unbound, `limit` clamped to `[1, 50]` (`400` on invalid, `405` on non-`GET`/`HEAD`), and `Cache-Control: public, max-age=15`.
2. **`GET /admin/api/world/summary` (`apps/collector/src/routes/shared-directory.ts` + `routes/admin.ts`):**
   - Wired behind existing Cloudflare Access JWT verification in `handleAdmin` (`404` when unauthorized in prod, `X-Robots-Tag: noindex`, `Cache-Control: no-store`).
   - Returns 1-glance multiplayer & AI-agent health: `totalWorldOps`, `totalSharedEdits`, `totalSnapshots`, `hiddenOpsCount`, `activeRings24h`, `actorCounts` (`humanOps`, `agentOps`, `distinctHumans`, `distinctAgents`), `topAgents`, and `topRings`.
3. **Tests (`apps/collector/src/routes/shared-directory.test.ts`):**
   - Real `node:sqlite` migration tests (zero PII verification, hidden-row exclusion, union region deduplication, 24h window filtering, prod admin Access `404`, unbound DB fallback) plus live Cloudflare `workerd` + local D1 E2E (`startTestWorker()`).

## Verification
- `node tools/check/src/cli.ts`: **PASS** (all 14 checks)
- `pnpm exec biome check apps/collector/src/router.ts apps/collector/src/routes/admin.ts apps/collector/src/routes/shared-directory.ts apps/collector/src/routes/shared-directory.test.ts`: **PASS** (4 files, 0 issues)
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`: **PASS** (0 errors)
- Full `pnpm --filter @arcward/collector test`: **22/22 files, 196/196 tests PASS** (`11.01 s`, incl. live Cloudflare `workerd` + local D1 E2E `src/routes/shared-directory.test.ts` `428 ms`).
