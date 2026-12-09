# 2026-12-09 — Feat #1829: wire live Caves HUD (`#1710`) into `?flags=caves-lighting`

**Tool / model:** `[antigravity gemini-flash-next]` (`@render-sky`)
**Branch:** `antigravity/feat-web-caves-hud-bridge` (off `origin/main@e9076816`)
**Issue:** `Closes #1829` (`Refs #1710`, `#1421`, `#1312`)

## What changed (`apps/web/src/caves-lighting/**` only)
- **`apps/web/src/caves-lighting/hud.ts`**:
  - Added pure telemetry sanitization & geometry helpers bridging `?flags=caves-lighting` to `@arcward/ui`'s dormant `caves-hud` panel (`CAVES_HUD_EVENT`, `CAVES_HUD_READY_EVENT`, `CAVES_HUD_ACTION_EVENT`):
    - `mapEntranceKindToShaftKind` mapping worldgen `'sinkhole' | 'mouth' | 'starwell'` cleanly to `'sinkhole' | 'cavern-mouth' | 'starwell'`.
    - `computeNearestShaftSummary` finding nearest shaft distance and wrap-safe ring bearing `[0, 360)` across closed `circumferenceM` seams.
    - `computeNextHeadlampCharge` tracking normalized suit headlamp battery reserve `[0, 1]` with clamped deltas (`dtS <= 5 s`).
    - `buildCavesHudDetail` sanitizing `depthBelowM`, `enclosure`, `waterDepthM`, `skylightLux`, `headlampCharge`, `nearestShaftDistM`, and `shaftBearingDeg`, staying dormant (`visible: false`) above ground and under Clean View (`html.aw-clean` / `.aw-ui.aw-clean`).
- **`apps/web/src/caves-lighting/boot.ts`**:
  - Streamed live `CAVES_HUD_EVENT` payloads on `sampleNow()` while underground or manually active (suppressing redundant hidden dispatches above ground once dormant).
  - Replayed latest `lastHudDetail` immediately upon `CAVES_HUD_READY_EVENT` (`#959` async startup safety).
  - Wired `CAVES_HUD_ACTION_EVENT` handlers for `'toggle-headlamp'` (syncing button presses with `Shift+C` / `setHeadlampEnabled`) and `'ping-shaft'` (re-scanning entrances, logging `caves_lighting.shaft.pinged`, and dispatching `{ v: PROTOCOL_VERSION, type: 'setWaypoint', pos, label }` when `app.sim?.send` is present).
  - Read `sampleScratch.flooded` & `waterDepthM` from `ctx.waterLevelM - pos.h`, tracked `prefers-reduced-motion: reduce` live changes, reset HUD/charge/mode on `app.onRingChange`, and removed all listeners + emitted `DORMANT_CAVES_HUD_DETAIL` (`active: false, visible: false`) on `stop()`.
- **`apps/web/src/caves-lighting/hud.test.ts`**:
  - Added Node unit & Rule-9 budget tests covering wrap-safe shaft distance/bearing, finite clamping, flooded chamber derivation, `CAVES_HUD_READY_EVENT` replay, `toggle-headlamp` & `ping-shaft` action events, `.aw-clean`, `prefers-reduced-motion` cleanup, ring switch resets, `stop()` teardown, and `measureBudget` (`0` raw `performance.now()` in `*.test.ts`).

## Verification (off-GPU)
- `pnpm exec biome check apps/web/src/caves-lighting docs/log/2026-12-09-web-caves-hud-bridge.md`: PASS (`0` fixes)
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node`: **PASS (`99/99` files, `445/445` tests)**
  - `[caves-hud-bridge] poll: raw=0.0624 ms norm=0.0624 ms factor=1.00` (vs `0.25 ms` real / `2.5 ms` Rule-9 10x CI cap)
  - `caves-lighting-poll: raw=0.0603 ms norm=0.0603 ms factor=1.00`
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo run typecheck lint --affected`: PASS (`2/2` tasks, `@arcward/web:lint` `331` files)
- `pnpm --filter @arcward/web build`: PASS (`627ms`)
