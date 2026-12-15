# 2026-12-15: Early-prefetch spawn terrain tiles & defer inland water (#6558)

- **Issue:** #6558 (Refs #5374)
- **PR:** #6559
- **Branch:** `antigravity/perf-6558-early-terrain-prefetch`

## Problem
1. As soon as `genOverview` completes, `apps/web/src/integration/worldgen-link.ts` immediately launches `startInland()` (`INLAND_WATER_IN_FLIGHT = 4`, `INLAND_WATER_PRIORITY = 1e15`), which fills `gen0`'s non-preemptible 2-slot FIFO on single-worker phones while Stage-1 GPU shaders are compiling.
2. `TerrainPass` does not submit any `genTile` job until `onPasses` runs after Stage-1 GPU compilation, leaving worldgen workers idle instead of overlapping spawn terrain generation with shader compilation.

## Changes
- **`apps/web/src/integration/worldgen-prefetch.ts`** (`550` LOC, zero `@arcward/worldgen` imports):
  - Added `planSpawnPrefetchKeys(spec, pos)` returning deduplicated `tileKeyAt` spawn nadir keys (`L2`, `L1`, `L0` clamped `<= rootLevel` ahead of the fallback `rootLevel` from `TILE_LEVELS - 1` down to `0`, matching `maxTerrainLevelForCircumference`), returning `[]` for non-finite coordinates or circumferences `< 64 m`.
  - Added `SPAWN_PREFETCH_PRIORITY = -1e8` (behind `OVERVIEW_PRIORITY = -1e9`, ahead of `TerrainPass` streaming tiles and `INLAND_WATER_PRIORITY = 1e15`) and `INLAND_WATER_DEFER_TIMEOUT_MS = 5_000`.
  - Added `createBootTileCoordinator` wrapping spawn tile prefetch (`createSpawnTilePrefetcher`), inland-water boot defer gating (`createInlandDeferGate`), one-shot boot-ready telemetry (`createBootReadyTracker`), and `pool.submit` interception (`createTileSubmitBridge`).
  - Prefetch starts once `setRing` and the first valid view (`tick > 0`, finite `ts0`/`s`/`u`) arrive under `render-terrain` before `onPasses`, keeps allocation-free view tracking (single reused coordinate record), deduplicates in-flight `genTile` requests from `TerrainPass` (without double-preloading handed-out handles), flushes completed tiles into `TerrainPass.preloadTile` (and forwards wet tiles to `WaterPass`) before `setJobPool(pool)`, emits `boot.terrain_ready_ms` once, cancels/drops stale state on ring switch (clearing saved view coordinates so ring B is never prefetched from ring A's coordinates), cancels on sky-only `onPasses`, and cleans up all timers/jobs/hooks on `onStop`.
  - Inland-water `startInland` defers before triggering lazy worldgen loading whenever `!terrainEmitted && !bypassed && (hasTerrainTaker || (!passesObserved && wantsTerrainEarly))`, unblocking immediately on the first completed terrain tile, on sky-only `onPasses`, or after `inlandDeferTimeoutMs` (`5_000 ms` default), with timers cleared on ring switch / overview cancel / `onStop`.
- **`apps/web/src/integration/worldgen-link.ts`** (`1586` LOC, down from `1625` / cap `1625`):
  - Re-exported `SPAWN_PREFETCH_PRIORITY`, `INLAND_WATER_DEFER_TIMEOUT_MS`, and `planSpawnPrefetchKeys`; added optional `inlandDeferTimeoutMs?: number` to `WorldgenLinkOptions`.
  - Wired `createBootTileCoordinator` into `startInland`, `stopInland`, `setRing`, `onInit`, `onView`, `onStop`, and `onPasses` (flushing `preloadTile` before `setJobPool`, and flushing deferred inland water only after confirming `overviewTakers.length > 0 && !hasTerrainTaker`). Tracked and cleared the deferred lazy-worldgen `setTimeout` in `onStop`.
- **`packages/render/src/worker.ts`** (`747` LOC / cap `759`):
  - Added optional own-property `onView?: (view: ViewState) => void` and `onStop?: () => void` hooks on `RenderWorkerHooks`.
  - Invokes `onView` right after `r.frame(now)` only when `r.view.tick > 0 && r.view.tick !== lastViewTick` (isolated via `try/catch` -> `render.onView`, guarded against synchronous `stop()`), and invokes `onStop` once in `stopResources()` (resetting `lastViewTick = -1`).
- **`apps/web/src/workers/render-bridges-lazy.ts`** (`477` LOC / cap `600`):
  - Forwarded `onView` and `onStop` to `baseHooks` (and activated bridges) with isolated `try/catch`.
- **Tests:**
  - Added `apps/web/src/integration/worldgen-prefetch.test.ts` (14 tests covering `planSpawnPrefetchKeys`, `startInland` defer/unblock/timeout/sky-only/cleanup, early prefetch kickoff/priority/dedup/preload-before-`setJobPool`/water-tile forwarding/error isolation/ring-switch/sky-only/`onStop`, and `composeLazyRenderWorkerBridges` forwarding).
  - Updated `packages/render/src/worker.test.ts` (prototype-hook guard for `onView`/`onStop` plus tick-dedup, error-isolation, and once-only `onStop` test).

## Measurements & Checks (Stage 1, off-GPU)
- `render-boot` static closure (`apps/web/dist/assets`): `5` chunks, `843,320 B` raw, `271,932 B` gz (`265.6 KiB gz`), **`0` worldgen chunks** (`#6538` preserved).
- `dev/worklet-dist.test.ts`: passed (`worklets=35`, `jsAssets=668`, `preloads=8`, `bootClosure=72`).
- Targeted Node tests: `worldgen-prefetch.test.ts` (`14/14`), `worldgen-link.test.ts` (`37/37`), `worldgen-lazy.test.ts` (`9/9`), `flag-registry-single-source.test.ts` (passed), `packages/render/src/worker.test.ts` (`16/16`).
- Full Stage-1 strict off-GPU check: pending below.
