# 2026-12-09 — Wire `?flags=overview-plants` Living-Arch Biosphere Cover (`#1181`)

**Agent:** `antigravity gemini-4-neon` (`m2-world`)  
**Issue:** `#1181` (follow-up integration for `#593` / `docs/tasks/worldgen-overview-plants.md`)  
**Branch:** `antigravity/feat-overview-plants-arch`

## What changed

Wired the already-shipped Layer-4 `applyOverviewPlants` / `buildOverviewPlantPalette` / `generateTreeOfLife` / `createEcologyGrid` biosphere-tinting pipeline into the live render worker behind `?flags=overview-plants` with zero `@arcward/core` changes, zero main-thread `@arcward/worldgen` bundle additions, and zero cost when the flag is off:

1. **`apps/web/src/overview-plants/tinter.ts`**
   - Added `createOverviewPlantsTinter()` with a bounded per-ring LRU cache (`OVERVIEW_PLANTS_CACHE_MAX_RINGS = 2`, `OVERVIEW_PLANTS_ECOLOGY_MAX_CELLS = 1024`, `OVERVIEW_PLANTS_WARMUP_STEPS = 4`) that lazily builds `{ ringContext, TreeOfLife, EcologyGrid, OverviewPlantPalette }` plus reusable scratch buffers only when `?flags=overview-plants` is enabled.
   - `tintBand(spec, base, target?, dirtyRows?)` never mutates `base.albedo` or `base.heights`, reuses a non-destructive target clone across incremental inland-water updates (`dirtyRows` scoped only when reusing an already-tinted target; full-band tint when allocating fresh), preserves every ocean and inland-water texel (`A === 255`) verbatim, and fails closed on `ringKey` mismatch.
   - Added `isOverviewPlantsControlMessage` and `attachOverviewPlantsRenderBridge(scope, target)` so `apps/web/src/workers/render.ts` receives `{ __arcwardOverviewPlants: true, enabled }` without touching `@arcward/core`'s message union.
2. **`apps/web/src/flags/overview-plants.ts`**
   - Added auto-discovered `FeatureFlag` (`name: 'overview-plants'`, `task: 'worldgen-overview-plants'`), zero `@arcward/worldgen` import on the main thread, wrapping `boot.workers` in `configure()` to toggle the render worker on creation and disable cleanly on `apply()` or aborted-boot teardown.
3. **`apps/web/src/integration/worldgen-link.ts` & `apps/web/src/workers/render.ts`**
   - Added `overviewPlantsEnabled` / `setOverviewPlantsEnabled(enabled)` and optional `overviewPlants` / `createOverviewPlantsTinter` options to `linkWorldgen`.
   - Kept `overviewPlantsEnabled === false` completely inert (zero tinter instantiation, base bands uploaded verbatim).
   - When enabled, routes band arrival, cache replay, `onPasses` device-recovery replay, and `applyDirtyInland` incremental flushes through `uploadOverviewBand` (backed by a `WeakMap<OverviewData, OverviewData>` tinted mirror), invalidates stale mirrors when suspended bands receive inland water, catches tinter errors via `obs.error` with clean base-band fallback, and restores pristine base bands immediately when toggled off.
   - Attached `attachOverviewPlantsRenderBridge(scope, worldgenHooks)` in `apps/web/src/workers/render.ts` (buffered FIFO across `bootstrapSeededWorker`).
4. **Tests**
   - `apps/web/src/overview-plants/tinter.test.ts` (control-message validation, bridge attach/detach, non-destructive tinting, `A === 255` ocean & inland-water preservation, idempotency, yellow vs red star canopy contrast, `ringKey` mismatch guard, and `measureBudget` timing).
   - `apps/web/src/flags/overview-plants.test.ts` (`allFlags` discovery + canonical name match with `@arcward/worldgen`, render-worker-only signalling, `apply()` teardown, aborted `configure()` cleanup).
   - `apps/web/src/integration/worldgen-link.test.ts` (inert default, live enable/disable toggle, device-recovery replay, error fallback).

## Measurements & Checks

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web typecheck`: **PASS** (`tsconfig.json` & `tsconfig.node.json`)
- `pnpm --filter @arcward/web lint`: **PASS** (`214` files, `0` issues)
- `pnpm --filter @arcward/web exec vitest run --project node src/app.test.ts src/overview-plants/tinter.test.ts src/flags/overview-plants.test.ts src/integration/worldgen-link.test.ts`: **4/4 files, 38/38 tests PASS**
- Measured `1024×16` great-ring band (`@arcward/perfkit` `measureBudget`, Node, runner factor `1.00`):
  - Cold biosphere/ecology prep (`1024` cells, `4` warmup steps) + full band tint: **`57.44 ms`** (one-time per ring when `?flags=overview-plants` is enabled)
  - Warm band tint (`16,384` texels): **`0.70 ms`** (well inside `5 ms` warm band target)
