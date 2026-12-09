# 2026-12-09 — Remote Headless MCP v2 Agent Explorer Tools (`apps/collector/src/mcp/**`)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-collector-remote-mcp-v2`

## What changed

Upgraded the Remote Headless MCP Server (`apps/collector/src/mcp/**`, `#3121`) with O'Neill Cylinder habitat awareness and 3 new deterministic agent explorer tools (zero `presence-do/`, `shared-edits/`, `router.ts`, `wrangler.jsonc`, `core`, or lockfile edits):

1. **Habitat-Aware Geometry & Generator Inspection (`apps/collector/src/mcp/habitat.ts`, `world-session.ts`, `topo-card.ts`, `tools.ts`):**
   - `resolveRingRuntime` natively resolves O'Neill Cylinder presets (`island-three`, `island-three-banded` with `bands: 6`, `rama`) and explicit `ends`/`bands`/`generator` overrides.
   - `describeHabitatGeometry()` reports `ends`, `bands`, `generator`, `isCylinder`, `interiorDiameterM`, `nearestEndCapDistM`, `endCapSide`, and exact Option B land-vs-window strip classification (`#3109`/`#3112` convention: even `bands >= 2` -> `floor(f * bands) % 2 === 0` Land, `=== 1` Window).
   - Included `habitat` in `observe_surroundings`, `render_topo_card` (plus SVG header badge `CAPS Ø6.5km · WINDOW` / `RIM`), `list_nearby_landmarks`, and `plan_route`.
2. **Pure-CPU Landmark Discovery & Route Planning (`apps/collector/src/mcp/navigation.ts`):**
   - `list_nearby_landmarks`: discovers worldgen `featuresNear` landmarks plus deterministic radial highland overlooks and coastal shorelines within `100..5,000 m` with wrap-safe bearings/distances and strip status.
   - `plan_route`: computes wrap-safe waypoint-by-waypoint routes (`4..24` steps, up to `10 km`) with elevation gain/loss, per-segment slope degrees, `steep_slope`/`very_steep`/`rim_boundary`/`end_cap_boundary`/`window_strip` warnings, and recommended locomotion mode (`walk` / `flycycle` / `fly`).
3. **Shared-World Activity Read Tool (`apps/collector/src/mcp/tools.ts`):**
   - `get_shared_world_activity`: read-only summary of recent human & AI beacons/cairns/echo-stones/markings in D1 `world_ops` (ring-wide or Level-5 region-scoped), honoring `hideAgents` and returning empty gracefully on unvisited `/r/` worlds.
4. **Tests (`apps/collector/src/mcp/mcp.test.ts`, `apps/collector/src/worker.test.ts`):**
   - Unit + live Cloudflare `workerd` + D1 E2E tests covering all 10 tools, O'Neill `bands: 6` land/window strips, `plan_route` warnings, `get_shared_world_activity`, and `< 1 ms` `render_topo_card` latency.

## Verification

- `node tools/check/src/cli.ts`: PASS (all 14 checks)
- `pnpm exec biome check apps/collector/src/mcp apps/collector/src/worker.test.ts`: PASS (`9` files, `0` issues)
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`: PASS (`0` errors)
- `pnpm --filter @arcward/collector test`: PASS (`17/17` files, `179/179` tests, `12.57 s`, including real Cloudflare `workerd` + D1 E2E for O'Neill `island-three-banded` `plan_route` and `get_shared_world_activity`)
- `renderTopoCard(horizon)` CPU budget: **`0.219 ms` normalised** (`0.219 ms` raw, `factor = 1.00`) vs `< 1 ms` / `5 ms` budget.
