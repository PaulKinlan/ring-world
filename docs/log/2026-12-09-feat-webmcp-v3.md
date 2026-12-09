# 2026-12-09 — WebMCP v3: Live Environment Telemetry, Route Window-Strip Avoidance & Generator Preview (`?flags=webmcp`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Branch:** `antigravity/feat-webmcp-v3`
- **Scope:** Strictly inside `apps/web/src/webmcp/**` + this log (zero edits to `apps/web/src/flags/webmcp.ts`, `packages/core`, `apps/collector/`, `tools/mcp-explorer/`, `field-guide/`, `fast-travel/`, `expedition-journal/`, or `pnpm-lock.yaml`; cold-boot-diet safe).

## What changed

1. **Live Environment Telemetry (`arcward_get_environment_telemetry` in `telemetry.ts`, `boot.ts`, `tools.ts`):**
   - Returns structured habitat geometry (`ends`, `bands`, `generator`, `radiusM`, `circumferenceM`), exact O'Neill `g(h) = 1 - h/R` gravity & land-vs-window strip classification, live `tAt()` daylight & solar phase (`night`/`dawn`/`day`/`dusk`), active feature flags, and latest `arcward:weather` snapshot listened on `window` (with `document` fallback and full removal in `stop()`, supporting both explicit `.severity` and raw `WeatherHudSnapshot` metrics).
2. **Route Planner Enhancements (`arcward_plan_route` in `route-planner.ts`, `tools.ts`):**
   - Preserves 100% backward compatibility with WebMCP v2 while adding `minHeightM`/`maxHeightM`, shorthand `{ targetS, targetU }`, and optional `avoidWindowStrips: true` ground detouring off Option B O'Neill window strips (`bands >= 2`) onto adjacent land-strip boundaries (`reroutedAroundWindowStrip`).
3. **Dynamic World Generator Preview (`arcward_preview_world_generator` in `telemetry.ts`, `tools.ts`):**
   - Dynamically validates any registered `@arcward/worldgen` generator via `listWorldGenerators()`, evaluates a compact deterministic terrain grid (`minElevationM`, `maxElevationM`, `meanElevationM`, `oceanFraction`), reports `rim`/`caps` compatibility, and builds a validated shareable `launchUrl` with `?flags=living-explore` (plus `oneill-cylinder&ends=caps&bands=...` for closed cylinders).
4. **Tests (`webmcp.test.ts`, `webmcp.browser.test.ts`):**
   - Updated tool count assertions (`9 -> 11`) and pinned deterministic Node + real Chromium tests for all 3 WebMCP v3 capabilities and `window` `arcward:weather` listener cleanup on `stop()`.

## Verification

- `node tools/check/src/cli.ts`: PASS (15/15 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `content-manifest`).
- `biome check apps/web/src/webmcp/`: PASS (9 files, 0 issues).
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (0 errors).
- `@arcward/web` Node Vitest (`webmcp.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`, `skeleton/bundle-diet.test.ts`): PASS (4/4 files, 16/16 tests, 1.07 s).
- `pnpm --filter @arcward/web exec vite build`: PASS (1,510 modules, 929 ms).

