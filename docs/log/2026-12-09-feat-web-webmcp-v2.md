# 2026-12-09 — WebMCP v2 Browser Agent Toolset Parity (`?flags=webmcp`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Branch:** `antigravity/feat-web-webmcp-v2`
- **Scope:** Strictly inside `apps/web/src/webmcp/**` + this log (zero edits to `packages/core`, `apps/web/src/flags/webmcp.ts`, `flag-hub/`, `mcp-connect/`, `agent-explorer/`, `habitat-telemetry/`, `ring-atlas/`, or `pnpm-lock.yaml`; cold-boot-diet safe).

## What changed

1. **Habitat Geometry & World Generator Catalog (`apps/web/src/webmcp/habitat.ts`):**
   - `describeWebMcpHabitat(spec, pos)` enriches `arcward_observe_surroundings` with O'Neill Cylinder & Open Ring habitat geometry (`ends`, `bands`, `generator`, `isCylinder`, `interiorDiameterM`, `widthM`, `circumferenceM`, `nearestEndCapDistM`, `endCapSide`, exact `#3109`/`#3112` `stripStatus`/`stripIndex`/`windowPairCount`) and local effective gravity `g(h)` via `@arcward/sim`'s `axialMicrogravityState(spec, pos.h)` (`effectiveGravityG`, `microgravityZone`, `zeroGFactor`).
   - `buildWebMcpWorldCatalog(activeSpec)` returns live registered `@arcward/worldgen` generators via `listWorldGenerators()`, curated Ringworld + O'Neill Option A/B presets (`amber-hollow`, `island-three`, `island-three-banded`, `rama`) with physical parameters (`radiusM`, `interiorDiameterM`, `widthM`, `circumferenceM`, `gravityG`, `rimSpeedMps`, `rotationPeriodS`, `urlPath`), and the currently loaded `activeWorld` summary.
2. **Deterministic Pure-CPU Waypoint Route Planner (`apps/web/src/webmcp/route-planner.ts`):**
   - `planWebMcpRoute(synced, target, steps)` computes wrap-safe waypoints over `@arcward/worldgen` (`heightAt` with `ground.heightAt` fallback), elevation gain/loss, slope warnings (`> 42°` `steep_slope`, `> 60°` `very_steep`), rim/end-cap boundary safety clamps (`rim_boundary` / `end_cap_boundary`), O'Neill Option B `window_strip` warnings, and recommended locomotion mode (`walk` / `flycycle` / `fly`).
3. **WebMCP Toolset & Shadow Cache (`apps/web/src/webmcp/{types,tools,shadow-world,boot}.ts`):**
   - Enriched `arcward_observe_surroundings` with `habitat` while keeping all existing `AgentSurroundings` fields verbatim.
   - Registered read-only **`arcward_list_world_generators`** and **`arcward_plan_route`** (9 total tools registered with `navigator.modelContext`, rate-limited, Pause / Take Over gated, cleanly unregistered on `stop()`).
   - Extended `specCacheKey` in `shadow-world.ts` with `ends`, `bands`, and `generator` so switching between Option A (`bands: 1`) and Option B (`bands: 6`) cylinders invalidates cached `RingContext`/`Ground`.
4. **Tests (`apps/web/src/webmcp/{webmcp.test,webmcp.browser.test}.ts`):**
   - Pinned all 9 tools, O'Neill Option B land/window strip + axial microgravity `g(h)`, world generator catalog, wrap-safe route planning, window-strip/end-cap warnings, Pause/Take Over blocking, and real Chromium WCAG 2.2 AA (`>= 4.5:1`) contrast & `stop()` cleanup.

## Verification

- `node tools/check/src/cli.ts`: PASS (14/14)
- `pnpm exec biome check apps/web/src/webmcp/`: PASS (8 files, 0 issues)
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json` & `tsconfig.node.json`: PASS (0 errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/webmcp/webmcp.test.ts src/mcp-connect/mcp-connect.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: PASS (5/5 files, 21/21 tests, 3.73 s)
- `pnpm --filter @arcward/web exec vite build`: PASS (1,424 modules, 1.58 s)

