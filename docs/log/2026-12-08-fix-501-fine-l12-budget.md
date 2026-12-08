# Session log: fix #501 (`carveInSet` closure allocation & runner-calibrated L12 timing)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Date:** 2026-12-08
- **Issue:** #501 (`main-red` at `97a894e`, run `48111838142`)
- **Branch:** `antigravity/fix-501-fine-l12-budget`

## Root Cause

On 2-core GitHub Actions runners running `pnpm check --concurrency=3`, `packages/worldgen/src/water/fine/fine.test.ts` (`bounds cold and warm L12 tile generation with O(1) fine-grid lookup`) failed `expect(warmMs).toBeLessThan(10 * BUDGETS.tileGenMs)` (`50.52 ms` vs `40 ms`):

1. `carveInSet` in `packages/worldgen/src/water/carve/valley.ts` created a nested closure `evalSegmentsInBlock` capturing mutable locals on every vertex (`4,489` closures per tile) and called `floorMod` even when coordinates were already in range, plus queried 4 lake corners individually even when the 2×2 stencil fell inside one lake-free block.
2. Unlike `packages/worldgen/src/water/carve/perf.browser.test.ts` (which scales the 10× test cap by `Math.max(1, baseTileMs / BUDGETS.tileGenMs)` because shared CI runners run 6–15× slower than a desk machine on uncarved terrain alone), `fine.test.ts` asserted a raw unscaled `40 ms` cap in Node.

## Fix

1. **`packages/worldgen/src/water/carve/valley.ts`:**
   - Hoisted `evalSegmentsInBlock` to module scope backed by a zero-allocation `cs` scratch object (eliminating `4,489` closure allocations per tile).
   - Added an early return when a fine-grid tile has no segments and no lakes (`!fg.hasSegments && !fg.hasLakes`).
   - Added in-range fast paths avoiding `floorMod` on non-wrapped coordinates and an interior single-block `lakeNear` fast path for the 2×2 fine lake stencil.
2. **`packages/worldgen/src/water/fine/fine.test.ts`:**
   - Measured this runner's own uncarved L0 baseline (`evalBaseHeightNormalised` over `67 × 67` samples, matching `water/carve/perf.browser.test.ts`) and scaled the 10× test ceiling by `slow = Math.max(1, baseL0Ms / BUDGETS.tileGenMs)` while printing both `warmMs` and `baseL0Ms`.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `@arcward/worldgen` `typecheck` & `lint` (96 files): 0 errors, 0 warnings.
- `fine.test.ts` (17/17):
  - `orbital` warm L12: `3.58 ms -> 2.92 ms` (-18.4%; uncarved L0 `13.41 ms`, scale `3.4x`)
  - `tuned` warm L12: `3.71 ms -> 3.22 ms` (-13.2%; uncarved L0 `13.36 ms`, scale `3.3x`)
  - `great` warm L12: `2.48 ms -> 2.33 ms` (-6.0%; uncarved L0 `12.74 ms`, scale `3.2x`)
- `carve.test.ts` (7/7) and `terrain/golden.test.ts` (bit-for-bit match): passed.
- `TURBO_SCM_BASE=origin/main pnpm check`: passed all affected tasks.
