# 2026-12-15 — fix(render/terrain): sync slopeTex with softened render heights and restrain harsh mid/far ridge normals (#6383)

## Context
Investigated remaining mountain/ridge crest sharpness under `#5374` / `#5375`:
1. `GpuTileCache.uploadLayer` (`packages/render/src/terrain/cache.ts`) ran `bakeTerrainLayer(...)` (populating `#slopeScratch` from un-softened `data.heights`) before `resolveSoftenedLayerHeights(...)` applied `softenPointyRenderHeights(...)` to `uploadHeights` (`#heightTex`), leaving softened geometric peaks shaded by un-softened opposing `+slope / -slope` normal flips.
2. `sampleSlopeSmoothC1` (`packages/render/src/terrain/terrain.wgsl`) faded out across `1,000..1,800 m`, reverting distant ridge silhouettes to hardware bilinear `slopeTex`, while mid-range rock `cragSlope` perturbation (`packages/render/src/terrain/terrain-material.wgsl`) applied full gradient noise on steep upper slopes.

## Changes
- `packages/render/src/terrain/cache.ts`:
  - Extracted shared `bakeSlopesFromHeights` helper (removing duplicated `Float16Array` / software FP16 loops in `bakeTerrainLayer`).
  - Exported `syncSoftenedLayerSlopes` and invoked it from `uploadLayer` whenever `uploadHeights !== bakedHeights`, re-baking `#slopeScratch` from `uploadHeights` while preserving `(0, 0)` water texels and `waterLevelM` coastal floor clamping (`0.000 ms` GPU cost).
- `packages/render/src/terrain/terrain.wgsl`:
  - Extended `sampleSlopeSmoothC1` fade band from `1,000..1,800 m` to `1,400..2,600 m` on `TER_HAS_SMOOTH_SLOPE`.
- `packages/render/src/terrain/terrain-material.wgsl`:
  - Added gentle steep-ridge restraint (`ridgeRestraint = mix(1.0, 0.76, smoothstep(0.24, 0.58, slope))`) to `cragSlope` so steep upper mountain ridges avoid excessive normal jaggedness while gentle slopes stay untouched.
- `packages/render/src/terrain/cache.test.ts`:
  - Added regression test verifying `GpuTileCache.uploadLayer` uploads synchronized softened slopes on mixed coastal spike tiles and `syncSoftenedLayerSlopes` short-circuits cleanly on planar tiles.

## Checks
- Targeted `packages/render` Node test (`src/terrain/cache.test.ts`): `19/19` passed (`452 ms`).
- Full Stage 1 off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`) and Stage 2 GPU/visual-ref runs recorded on PR comments.
