# Session log — migrate `@arcward/worldgen` hand-timed tests onto `measureBudget` (`Refs #1039`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Date:** 2026-12-09
- **Issue:** `Refs #1039` (`test: move the remaining hand-timed checks onto measureBudget (@arcward/perfkit)`)
- **Branch:** `antigravity/test-1039-worldgen-measure-budget`

## What I did

Migrated all **15** remaining test files in `packages/worldgen` that called `performance.now()` directly onto `measureBudget` from `@arcward/perfkit` (which `@arcward/worldgen` already depends on in `package.json`, requiring zero lockfile changes):

- **Chromium browser perf/worker tests (6 files):**
  - `packages/worldgen/src/terrain/perf.browser.test.ts` — removed the entire copied `measureCpuRefMs` / `bestCalibrated` / `bestOf` calibration harness explicitly called out in `#1039` and replaced it with `measureBudget`.
  - `packages/worldgen/src/water/carve/perf.browser.test.ts` — removed the hand-rolled `best()` loop and `evalBaseHeightNormalised` self-calibration in favor of `measureBudget`.
  - `packages/worldgen/src/life/shapes/perf.browser.test.ts` — migrated per-species `growTree` timings onto `measureBudget`.
  - `packages/worldgen/src/features/worker.browser.test.ts` — removed `bestOf` and migrated `sectorFeatures` (using pre-warmed contexts outside the timed closure) and `featuresNear` onto `measureBudget`.
  - `packages/worldgen/src/overview/worker.browser.test.ts` — migrated async 4-worker `genOverview` pool timing onto `measureBudget`.
  - `packages/worldgen/src/overview/inland-water.browser.test.ts` — switched informational whole-ring console timing log (non-budget) to `Date.now()`.
- **Node unit/budget tests (9 files):**
  - `packages/worldgen/src/climate/climate.test.ts` — removed `bestOf` and migrated `ringClimate` (pre-allocated contexts) and `climateInto` onto `measureBudget`.
  - `packages/worldgen/src/ecology/ecology.test.ts` — migrated full-ring `stepEcologyGrid` budget check onto `measureBudget`.
  - `packages/worldgen/src/features/features.test.ts` — removed `bestOf` and migrated `sectorFeatures` and `featuresNear` onto `measureBudget`.
  - `packages/worldgen/src/life/tree-of-life/tree-of-life.test.ts` — migrated batched `generateTreeOfLife` timing onto `measureBudget`.
  - `packages/worldgen/src/overview/plants/plants.test.ts` — migrated 16,384×32 `applyOverviewPlants` budget check onto `measureBudget`.
  - `packages/worldgen/src/volume/guards.test.ts` — migrated the remaining single-run `performance.now()` check in the 500,000 km `sweepCapsule` short-circuit test onto `measureBudget` (restoring spies before timing).
  - `packages/worldgen/src/volume/volume.test.ts` — migrated `applyBrush`, `fillPaddedChunk`, and untouched query comparisons onto `measureBudget`.
  - `packages/worldgen/src/water/fine/fine.test.ts` — migrated nested `buildSubLattice` leaf refinement, `fineCarveBlockAt` lookup, and warm L12 `generateTile` checks onto `measureBudget`.
  - `packages/worldgen/src/water/network/network.test.ts` — migrated per-province `generateWaterNetwork` budget check onto `measureBudget`.

## Checks & measurements

- `grep -rn 'performance\.now' --include='*.test.ts' packages/worldgen`: **0 matches**
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen run typecheck`: **PASS**
- `pnpm --filter @arcward/worldgen run lint`: **PASS** (`133` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node` (all 9 modified Node test files): **9/9 files, 108/108 tests PASS** (`11.53 s`)
  - `climate grid`: `2.68–10.47 ms` (`runner 1.00`, budget `20 ms`)
  - `overview-plants 16384x32`: `16.09 ms` (`runner 1.00`, budget `40 ms`)
  - `tree-of-life`: `0.2112 ms` (`0.1112 ms` norm, budget `2 ms`)
  - `volume/guards`: `500,000 km short-circuit 16.24 ms`, `extreme displacement 102.78 ms` (`runner 1.00`)
  - `volume/volume`: `applyBrush 0.328 ms` (budget `2 ms`), `fillPaddedChunk 0.196 ms` (budget `1.5 ms`)
  - `water/fine`: `0.14–0.94 ms/leaf` (budget `50 ms`), `L12 warm 2.17–2.63 ms` (budget `4 ms`)
  - `water/network`: `3.3–10.2 ms/province` (budget `50 ms`)
  - `features`: `sectorFeatures 4.71–14.99 ms` (budget `30 ms`), `featuresNear 1.799 us` (budget `20 us`)
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated` (all 6 modified Chromium files): **6/6 files, 8/8 tests PASS**
  - `terrain/perf`: `L0 = 1.993–2.416 ms` (budget `4 ms`), `heightAt = 0.893 us/call` (budget `5 us`)
  - `water/carve/perf`: `waterAt = 0.451–0.495 us` (budget `2 us`), `carved L0 = 2.244–2.403 ms` (budget `4 ms`)
  - `life/shapes/perf`: `growTree mean = 0.298 ms, max = 0.380 ms` (budget `20 ms`)
  - `features/worker`: `sectorFeatures = 1.22–5.27 ms` (budget `30 ms`), `featuresNear = 0.640–0.735 us` (budget `20 us`)
  - `overview/worker`: `pool(4w) = 10.0–19.6 ms` (budget `300 ms`)
  - `overview/inland-water`: PASS (`bishop` `0.6 s`, `tuned` `1.9 s`)

## What is left

- Continue `#1039` across remaining packages (`apps/collector`, `packages/render` disjoint files, and the small `dependencies` PR adding `@arcward/perfkit` to remaining packages + `tools/check` guard).
