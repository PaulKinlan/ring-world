# 2026-12-08 — Fix #1013: Worldgen Overview, Features & Placement Guards

- **Agent:** `antigravity render-taa` (`gemini-4-neon-xhigh`)
- **Issue:** `#1013`
- **Branch:** `antigravity/fix-1013-worldgen-guards` (branched off `origin/main@95a799f0`)

## What Was Done

Audited `packages/worldgen/src/{overview,features,life}/` for correctness, non-finite/overflow, determinism, and unbounded-loop defects, filed `#1013`, wrote TDD failing tests first (`5/5` files RED), and implemented minimal fixes inside `@arcward/worldgen`:

1. **`packages/worldgen/src/overview/inland-water.ts`:**
   - Added `assertPositiveFinite` checks for `circumferenceM` and `widthM` in `overviewProvinceCount`, `overviewStartColumn`, `makeOverviewInlandWater`, `addNetworkToOverview`, and `addPackedNetworkToOverview` (and positive finite `texelS`/`texelU`).
   - Bounded `cellM` to finite positive values with finite `cellA = cellM * cellM` and `cellM <= w.texelS * w.width` before mutating `w.added`, preventing `cellM = 1e30` in packed `Float32` buffers from hanging `accumulateCellOverlap` in an infinite `for (let xu = xa; xu <= xb; xu++)` loop and preventing `cellM = 1e200` from overflowing `cellA = Infinity` -> `NaN` in `coverM2`.
   - Added defense-in-depth `Number.isSafeInteger(xa) && Number.isSafeInteger(xb) && xb >= xa && xb - xa <= w.width` guard in `accumulateCellOverlap`.
   - Validated `net.nx`, `net.ny`, and typed-array lengths (`flags`, `levelM`, `widthM`, `lakeIndex`) in `addNetworkToOverview` prior to mutating `w.added`.
2. **`packages/worldgen/src/overview/plants/{palette,apply}.ts`:**
   - Sanitized non-finite leaf, bark, and base RGB channels in `buildOverviewPlantPalette` before clamping/averaging so `clamp(NaN, 0, 1)` cannot store `NaN` in `palette.{r,g,b}`.
   - Validated `grid.layout.{cols,rows,speciesCount}` and `grid.current.length` in `validateBlendAndPalette` before mutating `target.albedo` or `out`.
   - Filtered non-finite `canopyGain` (`!Number.isFinite(g) || g <= 0`), sanitized palette RGB via `clampUnit`, and guarded saturated/non-finite `effectiveBiomass` across both `sampleOverviewPlantColorUnchecked` and `applyOverviewPlants` so non-finite palette entries never produce `NaN` outputs, never wipe healthy species, and never break `applyOverviewPlants` idempotency (`0 !== NaN`).
3. **`packages/worldgen/src/overview/overview.ts`:**
   - Added finite positive `radiusM`/`widthM` validation in `overviewSize` and finite coordinate / positive finite dimension validation in `overviewTexelCoords`.
4. **`packages/worldgen/src/features/{probe,walking}.ts`:**
   - Added `normaliseRingPos(ctx, pos)` in `probe.ts` and switched `featuresNear` (`walking.ts`) to wrap `pos.ts0` modulo `ctx.tilesAround0` and `pos.s` carry safely before computing `absPos`, eliminating precision loss on safe-integer `ts0 > MAX_SAFE_INTEGER / TILE_BASE_M` and `Infinity`/`NaN` overflow on extreme finite `pos.ts0 = 1e308`.
   - Guarded non-finite coordinates, bounds, `radiusM`, and `dhds`/`slopeSq` in `probeStandableAbs` and `snapToStandableNear`.
5. **`packages/worldgen/src/life/placement/density.ts`:**
   - Wrapped `ts0` and `s` carry modulo `ctx.tilesAround0` (and huge `|s|` modulo `circumferenceM`) before summing in `normaliseTS` so extreme finite `(ts0, s)` such as `(1.79e308, 1.79e308)` never overflow `nTs0 + carry` to `Infinity` -> `NaN` in `plantCover` / `speciesDensity`.

## Verification (Post-Final-Edit)

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm exec biome check packages/worldgen`: **PASS** (`133` files, `0` errors/warnings)
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: **PASS** (`6/6` across `@arcward/worldgen`, `@arcward/sim`, `@arcward/web` in `1.565 s`)
- `pnpm --filter @arcward/web build`: **PASS** (`434` modules transformed, built in `485 ms`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: **PASS** (`31 passed | 1 skipped (32)`, `201 passed | 1 skipped (202)` in `17.30 s`)
  - Compact `worldgen-overview-plants` checksum unchanged: `0c754070`
  - Isolated `plants.test.ts` `16384x32` (524,288 texels, 32 sp): `median=19.31 ms`, `p95=26.31 ms` (budget `40 ms`)
  - `featuresNear` warm lookup: `2.694 us` isolated / `3.343 us` full-suite (budget `20 us`), `200/200 (100.0%)` density
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/overview/golden.browser.test.ts src/overview/inland-water.browser.test.ts src/overview/worker.browser.test.ts src/features/worker.browser.test.ts`: **PASS** (`4/4` files, `6/6` tests in `4.43 s`)
  - `[chromium-overview]` `tuned (8192x64): pool(4w) = 30.9 ms`, `great (16384x32): pool(4w) = 24.9 ms` (budget `300 ms`)
  - `[chromium-features]` `small: warmWater=1.53 ms`, `great: warmWater=5.76 ms` (budget `30 ms`); `featuresNear`: `1.945 us` / `1.570 us` (budget `20 us`)
