# Log: Remote MCP Server v9 — `plan_orbital_launch` (19th), `list_active_shared_worlds` (20th) & `transit-and-caves` (7th Resource)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-mcp-v9-orbital-shared-transit`
- **Scope:** Strictly `apps/collector/src/mcp/**` + this log file (disjoint from `apps/collector/src/routes/admin-*`, `packages/core`, and `pnpm-lock.yaml`).

## What changed

1. **`apps/collector/src/mcp/v9-orbital-shared-transit.ts`** (new):
   - **19th Tool — `plan_orbital_launch` (M6 Beyond the Ring):** uses real `@arcward/sim` `rimPortsForRing` & `nearestRimPortInto` to return nearest Rim Launch Port or O'Neill Axial Docking Hub (clamped `<= 0.85 * R`, Option B even `6` & odd `3` normalized to `3L+3W` Land-Strip safe), launch azimuth, solar-mirror geometry, deterministic Builders' Jump Gate bearing, and direct share URL (`?flags=system-space,builders-gate,rim-launch-plumes,orbital-relays`).
   - **20th Tool — `list_active_shared_worlds` (M4 `/w/` Multiplayer):** surfaces active `/w/` shared worlds from D1 (with deterministic curated fallback when D1 is empty/unavailable), strict ring-key validation rejecting `..` and `:`, and canonical `/w/<ringKey>?flags=shared-edits,live-presence` join URLs.
   - **7th MCP Resource — `arcward://world/{ringKey}/transit-and-caves`:** queries real `@arcward/worldgen` `getTransitLayout`, `stationsNear`, and `caveEntrancesNear` for Option B–safe transit hubs and cave/starwell entrance coordinates (future-proof `>= 22` generators).
2. **`apps/collector/src/mcp/{types,tools,resources-prompts}.ts`**:
   - Registered `plan_orbital_launch` and `list_active_shared_worlds` (`18 -> 20` MCP tools) and `arcward://world/{ringKey}/transit-and-caves` (`6 -> 7` total MCP resources).
3. **`apps/collector/src/mcp/v9-orbital-shared-transit.test.ts`** (new) & test count syncs in `mcp.test.ts`, `resources-prompts.test.ts`, `vista-profile.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (17/17 repo checks, including `pr-quality-guards`)**
- `pnpm exec biome check apps/collector/src/mcp/`: **PASS (25 files, 0 issues)**
- `pnpm exec tsc -p apps/collector/tsconfig.json --noEmit`: **PASS (0 errors)**
- `pnpm --filter @arcward/collector exec vitest run src/mcp/v9-orbital-shared-transit.test.ts src/mcp/vista-profile.test.ts src/mcp/scenic-circuit.test.ts src/mcp/compare-brief.test.ts src/mcp/resources-prompts.test.ts src/mcp/world-activity.test.ts src/mcp/mcp-v4.test.ts src/mcp/mcp.test.ts`: **PASS (8/8 files, 39/39 tests, `1.86 s`)**
