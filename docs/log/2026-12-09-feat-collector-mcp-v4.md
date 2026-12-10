# Session log: Remote Headless MCP Server v4 (`preview_world_generator`, `get_habitat_profile` & `plan_route` Option B detouring)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`contracts` worker)
- **Branch:** `antigravity/feat-collector-mcp-v4`

## What changed

Expanded Arcward's Streamable HTTP Remote Headless MCP server (`apps/collector/src/mcp/`) from 12 to **14 headless tools** while staying 100% backward compatible with all 12 existing tools:

- `apps/collector/src/mcp/profile.ts` (**new**):
  - `previewWorldGenerator()`: dynamically looks up any registered `@arcward/worldgen` generator via `listWorldGenerators()`, validates `ends` compatibility, samples a deterministic 64-point (`8×8`) terrain preview (`minElevationM`, `maxElevationM`, `meanElevationM`, `oceanFraction`), reports `supportsEnds`/`supportsBanded`, and emits a validated shareable `launchUrl` (`?flags=living-explore` + `oneill-cylinder` & `ends`/`bands` when `ends === 'caps'`).
  - `buildHabitatProfile()`: derives physical Ringworld / O'Neill astrophysics from `RingSpec` (`radiusM`, `interiorDiameterM`, `widthM`, `circumferenceM`, `rimSpeedMps`, `spinPeriodS`, `dayLengthS`, centrifugal gravity profile `g(h) = g_surface * max(0, 1 - h/R)` at `0 m`, `500 m`, `1,500 m`, and `0.9 * R`, Coriolis acceleration `2 * omega * v`, and Option B `bands >= 2` strip geometry).
- `apps/collector/src/mcp/navigation.ts`:
  - Added optional `PlanRouteOptions { avoidWindowStrips?: boolean }` (default `false`) to `planRoute()` plus `reroutedAroundWindowStrip` & `detouredWaypointCount` on `PlannedRoute`. When enabled on Option B banded O'Neill cylinders, snaps window-strip waypoints onto the nearest safe adjacent land-strip boundary (`32 m` safety inset) and re-samples terrain elevation so every waypoint stays grounded on solid land with zero `window_strip` warnings.
- `apps/collector/src/mcp/{types,tools}.ts`: registered `preview_world_generator` and `get_habitat_profile` (`14` total tools) and wired `avoidWindowStrips` into `plan_route`.
- `apps/collector/src/mcp/{mcp.test,mcp-v4.test}.ts`: updated `tools/list` assertion (`14` tools) and added full test coverage for all 3 MCP v4 features.

## Verification

- `node tools/check/src/cli.ts` — 15/15 repo checks passed
- `pnpm exec biome check apps/collector/src/mcp/` — 13 files checked, 0 issues
- `pnpm --filter @arcward/collector exec tsc --noEmit` — 0 errors
- `pnpm --filter @arcward/collector exec vitest run src/mcp/mcp.test.ts src/mcp/mcp-v4.test.ts` — 2/2 files, 12/12 tests passed (`1.3 s`, plus `mcp-v3.test.ts` unit suite 3/3 passed)
