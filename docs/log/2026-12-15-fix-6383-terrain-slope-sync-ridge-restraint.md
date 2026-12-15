# 2026-12-15 — fix(render/terrain): sync slopeTex with softened render heights and restrain harsh mid/far ridge normals (#6383)

## Context
Investigated remaining mountain/ridge crest sharpness under `#5374` / `#5375`:
1. `GpuTileCache.uploadLayer` (`packages/render/src/terrain/cache.ts`) ran `bakeTerrainLayer(...)` (populating `#slopeScratch` from un-softened `data.heights`) before `resolveSoftenedLayerHeights(...)` applied `softenPointyRenderHeights(...)` to `uploadHeights` (`#heightTex`), leaving softened geometric peaks shaded by un-softened opposing `+slope / -slope` normal flips.
2. `sampleSlopeSmoothC1` (`packages/render/src/terrain/terrain.wgsl`) faded out across `1,000..1,800 m`, reverting distant ridge silhouettes to hardware bilinear `slopeTex`, while mid-range rock `cragSlope` perturbation (`packages/render/src/terrain/terrain-material.wgsl`) applied full gradient noise on steep upper slopes.

## Changes
- `packages/render/src/terrain/cache.ts`:
  - Extracted shared `updateSlopesFromHeights` helper (`1,799` LOC < `1,814` frozen cap).
  - Exported `syncSoftenedLayerSlopes` and invoked it from `uploadLayer` whenever `uploadHeights !== bakedHeights`, adding softened height deltas `(uploadHeights - bakedHeights)` into `#slopeScratch` so softened crest normals match `#heightTex` geometry while preserving `(0, 0)` water texels, coastal floor clamping, and elevated waterfall river bank slopes (`0.000 ms` GPU cost).
- `packages/render/src/terrain/terrain.wgsl`:
  - Extended `sampleSlopeSmoothC1` fade band from `1,000..1,800 m` to `1,400..2,600 m` on `TER_HAS_SMOOTH_SLOPE`.
- `packages/render/src/terrain/terrain-material.wgsl`:
  - Added gentle steep-ridge restraint (`ridgeRestraint = mix(1.0, 0.76, smoothstep(0.24, 0.58, slope))`) to `cragSlope` so steep upper mountain ridges avoid excessive normal jaggedness while gentle slopes stay untouched.
- `packages/render/src/terrain/cache.test.ts`:
  - Added regression test verifying `GpuTileCache.uploadLayer` uploads synchronized softened slopes on mixed coastal spike tiles, preserves elevated river bank slopes, and short-circuits cleanly on planar tiles.
- `packages/render/src/waterfalls/__golden__/waterfalls-128x72.json`:
  - Refreshed golden snapshot (authorized Option A) after `syncSoftenedLayerSlopes` aligned softened `cataract-300m` gorge crest shading normals with the `#6224` softened heightfield (`1.90% -> 2.62%` vs pre-`#6224` golden, `0.00%` after refresh).

## Measurements & Checks
- Paired Metal 3 BAAB (`ref-from-the-ridge`, `1280x720`, `high`):
  - `gpu.terrain p50`: `B = (1.340 + 1.340) / 2 = 1.340 ms` vs `A = (1.345 + 1.339) / 2 = 1.342 ms` (`-0.002 ms` delta, budget `<= 0.015 ms`).
  - `gpu.frame p50`: `B = (3.345 + 3.386) / 2 = 3.366 ms` vs `A = (3.391 + 3.385) / 2 = 3.388 ms` (`-0.022 ms` delta).
- Targeted `packages/render` Node test (`src/terrain/cache.test.ts`): `19/19` passed (`440 ms`).
- Targeted `packages/render` browser test (`src/waterfalls/pass.browser.test.ts`): `7/7` passed (`0.00%` golden diff).
- Visual references (`@arcward/tool-bench test:browser`) and exact-head Stage 2 `pnpm check --strict` recorded on PR comments.
