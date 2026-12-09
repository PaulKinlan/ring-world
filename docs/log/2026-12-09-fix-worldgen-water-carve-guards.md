# 2026-12-09 — Fix worldgen/water `water-at.ts` & `carve/{prepare,streams,valley}.ts` guards

**Agent:** Antigravity (`gemini-4-neon`, swarm `bank-lip`)  
**Branch:** `antigravity/fix-worldgen-water-carve-guards`

## What changed
- `packages/worldgen/src/water/carve/valley.ts`:
  - Cleared `pointCtx = null` *before* calling `gatherRegion(..., pointSet)` in `pointSetFor()` so an exception inside `gatherRegion()` never leaves the previous `(pointCtx, pointTs0, pointUb)` cache key aliasing a wiped/partial `pointSet`.
  - Guarded `gatherRegion()` against nullish `ctx`/`set`, degenerate `circumferenceM`/`unitS`/`unitU`/`provincePeriodS <= 0`, and empty site sweeps (`ai < 0 || ns === 0`).
  - Guarded `segFlowDir()` against zero/non-finite `len` and `tl` (preventing `0 / 0 = NaN` flow vectors).
  - Guarded `carveInSet()` and `carvePoint()` against nullish `set`/`ctx` and degenerate `circumferenceM`.
- `packages/worldgen/src/water/carve/streams.ts`:
  - Guarded `gullyDepth()` against out-of-range/non-integer `dir` (e.g. `255` previously indexed `DI[255] = undefined -> NaN`), non-finite `rs`/`ru`, and degenerate `p.cellM`/`p.nx`.
- `packages/worldgen/src/water/carve/prepare.ts`:
  - Guarded `bankPlateauM(NaN)` (`-> 1`).
  - Validated `ctx`/`net`/positive finite `nx`/`ny`/`cellM`/`circumferenceM` in `prepareProvince()` and `ctx`/`provinceId` in `provinceCarve()` (`RangeError` instead of `TypeError`).
  - Added upper bound `x.cell >= n` across all three crossing loops (preventing OOB `levelL` writes).
  - Guarded `clearProvinceCarveCache()` and `gatherRadiusM()` against nullish `ctx`.
- `packages/worldgen/src/water/water-at.ts`:
  - Validated `ctx` eagerly in `createWater(ctx)` (`RangeError`) and guarded non-finite `ground`/`surfaceM`/flow and negative `surfaceM - ground` in `waterAt()`.
- `packages/worldgen/src/water/carve/carve.test.ts`:
  - Added TDD regression tests covering eager `createWater(null)` validation, `bankPlateauM(NaN)`, `prepareProvince`/`provinceCarve` validation, `gullyDepth` invalid `dir`/non-finite coords, null/degenerate `gatherRegion`/`carveInSet`/`carvePoint`, and `pointSetFor()` stale-cache survival across a throwing `gatherRegion` call.

## Verification
- TDD: before patching, new regression test in `carve.test.ts` failed (`createWater(null)` did not throw).
- After patching:
  - `@arcward/worldgen` `vitest run src/water/carve/carve.test.ts src/terrain/golden.test.ts src/water/wasm.test.ts src/water/network/golden.test.ts`: **4/4 files, 16/16 tests PASS** (all terrain & water golden fingerprints bit-exact; `prepareProvince = 0.44-1.14 ms`).
  - `@arcward/worldgen` `tsc --noEmit`: PASS.
  - `biome check` (`5` files, `0` issues): PASS.
  - `node tools/check/src/cli.ts`: PASS.
