# 2026-12-09 — `fix-1947-worldgen-features-guards`

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `contracts`)
- **Issue:** `#1947` (`bug(worldgen/features): fix Great-ring wrap seam, maxSecJ rounding, radiusM overflow & probe/sector NaN guards`)
- **Branch:** `antigravity/fix-1947-worldgen-features-guards`

## What changed

Strictly inside `packages/worldgen/src/features/{probe.ts,sector.ts,walking.ts,features.test.ts}` (100% disjoint from PR #1887's `features/wasm/`):

1. **`packages/worldgen/src/features/walking.ts`:**
   - Fixed the Great-ring float64 wrap seam bug in `featuresNear()`: on Great rings (`C ~ 9.42e11`, 1 ULP = `1.22e-4 > 1e-6`), `C - 1e-6 === C` and `minRawS + C === C` for tiny negative `minRawS`, which previously caused `a = Math.floor(C / S) = secCountS > b = secCountS - 1` and silently skipped the last sector `secCountS - 1`. Clamping both `a` and `b` to `[0, secCountS - 1]` and wrapping with `Math.min(minRawS + C, C)` guarantees the last sector is included.
   - Added `maxSectorJ()` helper used by both `walkingFeatureId()` and `featuresNear()` that shrinks `maxJ` while `(maxJ - 0.5) * S >= halfWidthM`, preventing floating-point boundary rounding from throwing `RangeError: has empty bounds` inside `sectorBoundsFor()`.
   - Guarded huge finite `radiusM` (`!Number.isFinite(radiusM * 2)` / `!Number.isFinite(maxSpanCs)`) so full-ring sector and walk-cell loops never compute `±Infinity` loop bounds.
   - Validated non-null `ctx`, `ctx.spec`, `pos`, and finite positive ring/sector dimensions in `featuresNear()` and `getWalkCache()`.

2. **`packages/worldgen/src/features/probe.ts`:**
   - Guarded `normaliseRingPos()` and `makeNormPos()` against nullish/non-finite inputs and degenerate `ctx` (`circumferenceM <= 0`, `tilesAround0 <= 0`) so `NaN` coordinates never escape.
   - Guarded `shortestDeltaS()` against non-finite inputs, `circumferenceM <= 0`, subtraction overflow, and multi-circumference deltas (`|d| > 1.5 * C`) while keeping the fast path bit-identical for all normal `[0, C)` inputs.
   - Validated `outHeights.length >= 8` in `evalStencilHeightsInto()`.
   - Guarded `evalVistaEye17Ts()` against non-finite `absS`/`u`/`h0`, degenerate `radiusM <= 0` (`inv2R = Infinity`), and non-finite terrain height samples.
   - Guarded `analyseStencil()`, `scoreShoreFeature()`, and `scoreWaterfallFeature()` against non-finite inputs and negative denominators (`refReliefM <= -10`, `reliefM = -45`, `dropM = -45`, `dischargeM3s = -60`) so scores stay finite and within their documented bounds.
   - Guarded `collectBlockWaterfalls()`, `findCellWaterfall()`, and `probeAdjacentWaterM()` against nullish `ProvinceCarve`, invalid `circumferenceM`/`cellM`, non-finite bounds, out-of-range CSR bucket indices, and non-finite water surface heights.

3. **`packages/worldgen/src/features/sector.ts`:**
   - Validated non-null `spec`/`ctx` and finite positive `circumferenceM`, `widthM`, `sectorSizeM`, `halfWidthM`, and `tilesAround0` in `sectorBoundsFor()` and `sectorFeatures()`.
   - Rejected non-finite `cand.metric` in `insertDiverse()`.

4. **`packages/worldgen/src/features/features.test.ts`:**
   - Added regression tests covering all `#1947` guards (degenerate specs/contexts, Great-ring tiny negative wrap seam, multi-wrap `shortestDeltaS`, `normaliseRingPos`/`makeNormPos` `NaN` guards, undersized `evalStencilHeightsInto` buffer, degenerate `radiusM` in `evalVistaEye17Ts`, negative denominator & `NaN` scoring in `analyseStencil`/`scoreShoreFeature`/`scoreWaterfallFeature`, malformed `ProvinceCarve` CSR buckets, and exact `widthM = 3 * S` `maxSectorJ` rim queries).

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: **PASS**
- `pnpm --filter @arcward/worldgen exec biome check src/features/probe.ts src/features/sector.ts src/features/walking.ts src/features/features.test.ts`: **PASS** (`4` files, `0` errors, `0` warnings)
- `pnpm --filter @arcward/worldgen exec vitest run src/features/features.test.ts src/features/wasm.test.ts`: **PASS** (**2/2 files, 19/19 tests**, `6.45 s`; 200/200 100.0% density; `sectorFeatures small = 0.88 ms`, `great = 5.34 ms` vs `30 ms` budget; `featuresNear warm = 2.266 us` vs `20 us` budget; WASM speedups `grid 3.12x`, `vista24 2.37x`, `snap64 2.36x`)
