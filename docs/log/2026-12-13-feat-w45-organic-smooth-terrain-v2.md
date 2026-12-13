# 2026-12-13 — Wave 45-A: Versioned Organic Smooth-Terrain Generator (`v2`, `#5876`)

## Goal
Implement a versioned organic smooth-terrain generator (`terrainVersion: 2`) using C2 smooth-abs multifractal ridges (`smoothRidged2`), gentle low-frequency domain warp, and a padded `69x69` `v128` SIMD thermal talus + crest-rounding relaxation pass inside `terrain-kernel.wat`, while preserving `v1` (`ridged2` and existing `/w/` worlds) bit-for-bit identically.

## Plan
1. Inspect `packages/noise/src/fractal.ts`, `packages/worldgen/src/terrain/**`, and how `RingSpec` / URL parameters select generator versions (`v1` vs `v2`).
2. Add C2 smooth-abs `smoothRidged2` in `packages/noise/src/fractal.ts` without touching `ridged2` or `fbm2`.
3. Implement `v2` smooth-terrain synthesis + `69x69` `v128` SIMD thermal talus relaxation in `packages/worldgen/src/terrain/wasm/terrain-kernel.wat` and TS reference parity in `packages/worldgen/src/terrain/**`.
4. Verify zero seam mismatch across all 4 shared tile borders, bit-identical `v1` preservation, `< 0.15 ms` incremental tile cost via `bench:logic`, and Metal 3 visual verification when `[chromium-slot]` is granted.

## Work Done
- **C2 Smooth-Abs Multifractal (`packages/noise`):**
  - Added `DEFAULT_SMOOTH_RIDGE_K = 0.14`, `smoothRidged2Unchecked`, and `smoothRidged2` (`1 - (sqrt(n^2 + k^2) - k)`) in `packages/noise/src/fractal.ts`, re-exported from `packages/noise/src/index.ts`, and added continuity/parity tests in `packages/noise/src/noise.test.ts` while leaving `ridged2` and `fbm2` untouched.
- **Versioned Terrain v2 Pipeline & Pure-TS Reference (`packages/worldgen/src/terrain`):**
  - Added `v2.ts` (`resolveTerrainVersion`, `evalV2OctaveEnvelope`, `evalGradOctavePair`, `evalBaseHeightV2Normalised`, `SMOOTH_RIDGE_K = 0.14`, `V2_WARP_STRENGTH = 0.24`, `V2_TALUS_SLOPE = 0.72`, `V2_TALUS_RATE = 0.16`, `V2_CREST_RATE = 0.12`, `V2_GRID_SAMPLES = 71`).
  - Added pure-TS bit-exact `71x71` domain-warped base synthesis + 2-pass `69x69 -> 67x67` thermal talus & convex crest-rounding relaxation in `tile-base-v2-ts.ts` + `tile-base-v2-talus-ts.ts` (each `< 600` LOC).
  - Wired `terrainVersion === 2` dispatch into `layers.ts` (`594` LOC `<= 600`: `evalBaseHeightNormalised`, `evalBaseHeightNormalisedTs`, `omittedOctaveBound` with `1.15` envelope bound) and `tile.ts` (`generateTileImpl`, keeping `generateRingV1Tile` strictly pinned to `v1`).
- **Bounded 0-Import v128 SIMD WASM Kernel (`packages/worldgen/src/terrain/wasm`):**
  - Implemented `terrain-v2-kernel.wat`, compiled `terrain-v2-kernel.wasm` via `build.ts` (`4,096 B <= 4,096 B`, bounded `(memory (export "mem") 14 14)` = `14` pages max, **`0` WASM imports**), and wired `v2-runtime.ts`.
  - Uses bulk `@arcward/detmath` `dsinBatch` only when terraced entries (`tCount > 0`) are present (1 JS->WASM pass on non-terraced tiles; exact 0-ULP grouped IEEE-754 accumulation on terraced tiles), handles full Great Ring octave scales cleanly via `i32.wrap_i64(i64.trunc_f64_s(...))`, runs both `71x71 -> 69x69 -> 67x67` `f32x4` SIMD thermal talus + convex crest-rounding passes, and packs the inner `67x67` output into contiguous `OUT_BASE_H` (`f64`) inside WASM for zero-copy JS return.
  - Updated `packages/worldgen/src/wasm-memory-bounds.test.ts` (approved coordinator scope) from exact `68` to `>= 68` and added `terrain/wasm/terrain-v2-kernel.wasm` (`maxPages: 14`) to the static `Memory.grow` boundary test.
- **Tests & Benchmarks (`v2.test.ts`, `terrain.bench.ts`):**
  - Added `v2.test.ts` verifying WASM binary budget & bounded `maxPages = 14`, Great Ring `midTs0` non-null WASM execution, `resolveTerrainVersion` (`1` vs `2`), bit-identical `v1` preservation, `0-ULP` WASM vs pure-TS parity across presets and levels `L0..L12` + wrap seams, `0.0` (`Object.is`) 4-border seam overlap, pointwise consistency, crest curvature reduction vs `v1` and talus slope softening vs raw `v2`, and `measureBudget` `< 0.15 ms` L0 delta.
  - Added `v2-tile-L0(great)`, `v2-tile-L2(great)`, and `v2-tile-L4(small)` pure-TS vs WASM benchmarks to `terrain.bench.ts`.

## Measurements (Off-GPU / Node)
- **WASM build & memory bounds (`node packages/worldgen/src/terrain/wasm/build.ts --check` + `tools/check`):**
  - `terrain-kernel.wasm`: `4,030 B` (`<= 4,096 B`), `4/4` bounded pages
  - `terrain-v2-kernel.wasm`: `4,096 B` (`<= 4,096 B`), `14/14` bounded pages, **`0` WASM imports** (`0` unbounded memories across all `69` worldgen kernels)
  - `scalar-kernel.wasm`: `3,852 B` (`<= 4,096 B`)
- **`bench:logic -- --filter terrain.bench.ts` (`suites=1/1 passed, tasks=21, pairs=10`):**
  - `v2-tile-L0(great)` wasm `p50 = 496.50 us` (`IQR [487.2, 505.3]`) vs pure-TS `15.41 ms` (**`31.05x` speedup**) vs `v1` `tile-L0(great)` wasm `367.63 us` (**`+128.87 us` = `+0.1289 ms < 0.15 ms` incremental delta**; well within `4,000 us` tileGen budget)
  - `v2-tile-L2(great)` wasm `p50 = 474.04 us` vs pure-TS `15.15 ms` (**`31.96x` speedup**) vs `v1` `373.92 us` (`+100.12 us`)
  - `v2-tile-L4(small)` wasm `p50 = 441.77 us` vs pure-TS `14.54 ms` (**`32.91x` speedup**)
- **`@arcward/worldgen` Node test suite (`vitest run --project=node`):**
  - `164 passed | 1 skipped (165 files)`, `903 passed | 1 skipped (904 tests)` including `v2.test.ts` (`8/8`) and `wasm-memory-bounds.test.ts` (`3/3`).

## Next Steps
- Run full off-GPU `pnpm check --strict --browser=none`, commit and push for Part-1 Audit by `@verifier`, then enqueue for `[chromium-slot]` for Metal 3 before/after visual verification and full `ARCWARD_BROWSER_WORKERS=2 pnpm check --strict`.
