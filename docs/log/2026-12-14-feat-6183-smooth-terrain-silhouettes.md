# 2026-12-14 — feat #6183: Soften pointy terrain ridge cusps, coarse LOD spikes, and normal faceting

## Diagnosis

In response to user feedback (*"landscape sometimes looks far too pointy"*), inspecting `packages/render/src/terrain/` without touching deterministic `packages/worldgen` elevation heights revealed four rendering-side contributors:

1. **Unfiltered height sampling on `ridged2` cusps and coarse CDLOD tiles (`terrain.wgsl`):** `sampleHeight`, `sampleCoarseHeight`, and `sampleFarCoarseHeight` point-loaded single `heightTex` texels (`r32float` `67×67`), turning narrow `1 - |noise|` cusps and coarse `stride 2/4` vertices into sharp triangular spikes.
2. **Delayed close-range cubic slope smoothing (`terrain.wgsl`):** `sampleSlopeSmoothC1` ramped in only over `18..66 m`, leaving close ridge crests (`6..40 m`) with visible central-difference creases.
3. **Mid/far normal & specular sharpness (`terrain.wgsl`, `surface-helpers.wgsl`, `terrain-material.wgsl`):** `cragSlope` perturbation (`0.14 / 0.13 / 0.09`) and un-damped distant `landSpec` emphasized sharp facet edges on steep hills and mountain ridges.
4. **Conservative curvature-CDLOD ridge split caps (`curvature-cdlod.ts`):** `RIDGE_MIN_SCREEN_PX` (`0.85`), `RIDGE_SPLIT_RATIO` (`0.54`), and `MAX_RIDGE_SPLITS_PER_FRAME` (`12`) left curved horizon ridges coarser than necessary even when flat ocean/plain merges freed tile slots.

## Implementation

- **`packages/render/src/terrain/terrain.wgsl`:**
  - Added `loadSmoothTerrainHeight` using only the existing 1-texel overlap apron (`[0..66]`) inside `67×67` `heightTex` so adjacent tile borders and CDLOD morph boundaries remain bit-exact and crack-free.
  - Early-outs at `r <= waterLevel + 1.5` and camera distance `<= 24 m` so oceans, shorelines, and ground underfoot match worldgen 1:1.
  - Beyond `24..72 m` and `waterLevel + 1.5..7.5 m`, distinguishes 2D needle spikes (`min(lapS, lapU)`) and sharp 1D V-crests (`excess - cuspThresh`) plus sub-grid coarse aliasing (`stepM > 4 m`), rounding upward cusps smoothly toward the cardinal neighbor mean while leaving valleys, gentle domes, and planar slopes untouched.
  - Ramped `sampleSlopeSmoothC1` earlier (`6..30 m` vs `18..66 m`) and added `farSpecCalm` distance damping (`1.0 -> 0.45` across `180..1200 m`) on `landSpec`.
- **`packages/render/src/terrain/surface-helpers.wgsl` & `terrain-material.wgsl`:** Calmed `cragSlope` gradients (`0.14/0.13/0.09 -> 0.10/0.09/0.06`) while keeping both far and near paths matched.
- **`packages/render/src/terrain/curvature-cdlod.ts`:** Adjusted `RIDGE_MIN_SCREEN_PX` (`0.65`), `RIDGE_SPLIT_RATIO` (`0.68`), and `MAX_RIDGE_SPLITS_PER_FRAME` (`16`) strictly inside flat-merge savings (`mergesDone`) and `cap` headroom.
- **Tests:** Added WGSL composition assertions in `curvature-cdlod.test.ts` and a WebGPU `DepthProbePass` regression test in `pass.browser.test.ts` verifying isolated 1-texel ridge spikes beyond `72 m` soften cleanly while flat/broad terrain stays intact.

## Verification

- Biome + `@arcward/render` Node tests + strict off-GPU Stage 1 `pnpm check --strict --browser=none` executed cleanly before marking ready (Stage 2 WebGPU Chromium verification queued for `[chromium-slot]`).
