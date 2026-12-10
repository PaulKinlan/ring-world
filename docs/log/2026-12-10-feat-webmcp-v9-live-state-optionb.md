# 2026-12-10 — M4 WebMCP v9: Live M3–M6 Activity Telemetry, Defaulted Option B `3L+3W` & Clean-View / Forced-Colors Parity

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`, PR `#101`)
**Branch:** `antigravity/feat-webmcp-v9-live-state-optionb`

## What changed

1. **Live Passive M3–M6 Activity Readouts in `arcward_get_environment_telemetry` (`apps/web/src/webmcp/{types.ts,telemetry.ts,tools.ts,boot.ts}`):**
   - Added `WebMcpLiveActivitySnapshot` (`shelter`, `flight`, `transit`, `digging`, `systemSpace`, `sharedWorld`) and `createWebMcpLiveActivityTracker()` aligned 1:1 with live M3–M6 event emitters:
     - `arcward:building-enclosure` (`enclosed`, `hearthLit`, `pressurized`, `enclosure`)
     - `arcward:craft-flight-envelope` (all 5 `#3410` regimes: `surface-aero`, `stratosphere-blend`, `exosphere-rcs`, `orbital-handoff`, `oneill-axial-lowg`)
     - `arcward:transit-ride` (`UiTransitRidePhase` active rides, clearing on `active: false`, `ride: null`, or `phase: 'idle'`)
     - `arcward:dig-salvage-yield` (`stratum`, `excavatedVolumeM3`, `depthBelowSurfaceM`)
     - `arcward:system-space-render` (`active`, `launchArcProgress`, `gateApproach01`, `mirrorDeploy`)
     - `arcward:shared-world-sync` (`Array.isArray(activeRegions)` length + `Math.max(rejectedCount, evictedCount)` eviction-safe rollback count)
   - Wired `{ passive: true }` `WeakSet<Event>`-deduplicated `doc -> win` listeners for all 6 live activity events + `arcward:weather` in `boot.ts`, cleanly reset on `onRingChange`, and detached from both `doc` & `win` in `stop()`.
   - Preserved the exact 20 registered WebMCP tool names (`WEBMCP_TOOL_NAMES`) for 100% compatibility with `mcp-connect`.

2. **Defaulted O'Neill Option B `3L+3W` Strip Awareness (`apps/web/src/webmcp/habitat.ts`):**
   - Added pure `resolveWebMcpOptionBBands(spec)` normalizing defaulted `ends: 'caps'` + `generator: 'oneill-banded-v1'` (omitted `bands`) -> `6` alternating strips (`3L+3W`), while honoring explicit even `6` / odd `3` -> `3L+3W` and keeping explicit `bands: 1` (Option A) and `ends: 'rim'` (open ring) unchanged.
   - Wired `resolveWebMcpOptionBBands` into `classifyWebMcpHabitatStrip`, `describeWebMcpHabitat`, and `buildWebMcpWorldCatalog`.

3. **4-Selector Clean View, IME `229`, Ref-Counted `<style>`, & Forced-Colors Parity (`apps/web/src/webmcp/boot.ts`):**
   - Preserved `#3344`'s `.aw-webmcp-pill` top-center stacking (`60 -> 108 -> 152 -> 196 -> 240 px`) untouched.
   - Added `html.aw-clean` + `body.aw-clean` (4-selector Clean View parity), `:hover:not(:disabled)` + `:disabled` (`ButtonFace` / `GrayText`, `opacity: 1`), `@media (prefers-reduced-motion: reduce)`, and `forced-color-adjust: auto` with zero `!important`.
   - Added `e.keyCode === 229` (IME) and `doc.body?.classList?.contains('aw-clean')` to `shouldIgnoreWebMcpHotkey`, exported `WEBMCP_CSS`, and ref-counted `<style id="aw-webmcp-style">` so `stop()` removes it cleanly.

## Checks & Measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm exec biome check apps/web/src/webmcp/`: **15 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `pnpm --filter @arcward/web exec vitest run --project node src/webmcp/webmcp.test.ts src/skeleton/bundle-diet.test.ts`: **2/2 files, 15/15 PASS (`1.73 s`)**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/webmcp/pill-layout.browser.test.ts src/webmcp/webmcp.browser.test.ts`: **2/2 real Chromium `1440×900` PASS (`11 ms` + `68 ms`, `0 px` overlap)**
- `pnpm --filter @arcward/web exec vite build`: **PASS (`2,046` modules, `1.20 s`)**
