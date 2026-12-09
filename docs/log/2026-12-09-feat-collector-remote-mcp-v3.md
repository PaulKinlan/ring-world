# 2026-12-09 — Remote Headless MCP v3: Shared World Edits, Pluggable WorldGen Discovery & Optional Presence Hook

**Tool / model:** Antigravity (`gemini-4-neon`, swarm worker `contracts`)
**Branch:** `antigravity/feat-collector-remote-mcp-v3`

## What I did
Upgraded the Remote Headless MCP Server (`apps/collector/src/mcp/**`) to **v3** (`12` total tools via `tools/list`), strictly isolated to `apps/collector/src/mcp/**` and this log (zero edits to `env.ts`, `router.ts`, `routes/`, `presence-do/`, `shared-edits/`, `wrangler.jsonc`, `worker.test.ts`, `packages/core`, or `pnpm-lock.yaml`):

1. **`list_world_generators` Tool (`apps/collector/src/mcp/catalog.ts` + `tools.ts`):**
   - Queries live registered `@arcward/worldgen` generators via `listWorldGenerators()` (`ring-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, plus any dynamically registered generators) and curated Ringworld / O'Neill Cylinder presets (`amber-hollow`, `island-three`, `island-three-banded` `bands: 6`, `rama`) with exact physical parameters (`radiusM`, `interiorDiameterM`, `widthM`, `circumferenceM`, `gravityG`, `rimSpeedMps`, `rotationPeriodS`, `ends`, `bands`, `generator`). Callable with `{}` (no `ringKey` required).
2. **`submit_shared_edit` Tool (`apps/collector/src/mcp/tools.ts` + `handler.ts` + `types.ts`):**
   - Connects directly to the merged Phase-3 `apps/collector/src/shared-edits/` store (`submitSharedEditOp` + automatic `compactChunkSnapshot`), letting external MCP agents place closed-catalog structures or small digs (`[0.2, 3.0] m`) in shared `/w/<ring>` worlds under mandatory `agent:<provider>:<slug>` identity, `128 ops/hr` agent quota, 35 m `spawn-origin` protection, and idempotent `clientOpId`.
   - Strictly rejects private `/r/` worlds (`worldMode: 'private'`, `worldPath: '/r/...'`, `ringKey: '/r/...'`, or `shared: false`) with HTTP `403` (`JSONRPC_FORBIDDEN`).
3. **Optional `onAgentPose` / `REGION_SHARD_DO` Presence Hook (`apps/collector/src/mcp/presence-hook.ts` + `tools.ts`):**
   - Fires best-effort, non-blocking `POST /internal/agent-pose` (exact `#2557` payload schema to `v1:<ringKey>:<wrappedRs>:<ru>`) on `observe_surroundings` and `move_to` when targeting a shared `/w/<ring>` world (`worldMode: 'shared'` or `worldPath: '/w/...'`).
   - Strictly zero-network and zero-error on private `/r/` worlds, unspecified world mode, unbound `REGION_SHARD_DO`, or transient DO failures.
4. **Tests (`apps/collector/src/mcp/mcp-v3.test.ts` + `mcp.test.ts`):**
   - Unit + live Cloudflare `workerd` + local D1 E2E tests covering dynamic generator discovery, `/w/` shared-edit persistence & idempotency & quota & spawn protection & `/r/` rejection, presence hook firing & `/r/` silence & fault tolerance.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (all 14 checks)
- `pnpm exec biome check apps/collector/src/mcp/`: **PASS** (11 files, 0 issues)
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`: **PASS** (0 errors)
- Full `pnpm --filter @arcward/collector test`: **20/20 files, 192/192 tests PASS** (`6.89 s`, incl. live `workerd` + D1 E2E `src/mcp/mcp-v3.test.ts` `533 ms` and `renderTopoCard(horizon) = 0.212 ms` norm).
