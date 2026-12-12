# 2026-12-11 — Terrain Through the Year: Moving Snow Line, Lying Snow & Dry Grassland (#5210)

**Agent:** `[antigravity gemini-4-neon-high]` (`render-terrain`)  
**Issue:** `#5210` (`render-terrain-seasons`, Design 62 *The land through the year*)  
**Branch:** `antigravity/feat-5210-render-terrain-seasons`

## What changed

- **Temporary exact `SEASON_LOOK_WGSL` mirror (`packages/render/src/terrain/materials/season-mirror.ts`):**
  - Mirrors `PR #5240`'s (`#5207` `render-season-look`) `SEASON_LOOK_WGSL` and CPU helpers (`seasonDryTintCpu`, `seasonSnowOnFlatCpu`, `seasonSnowLineMCpu`) character-for-character inside `packages/render/src/terrain/materials/**` so `#5210` stages cleanly while `PR #5240` is in flight. Once `PR #5240` lands on `main`, this file deletes cleanly with a 1-line import swap to `../../season-look/index.ts`.
- **Terrain material shader (`packages/render/src/terrain/terrain-material.wgsl`):**
  - Updated `surfaceSnowFactor(heightM, slope, materialId, snowLineM)` to shift the effective snow line via `seasonSnowLineM(snowLineM)` (`snowLineM + frame.seasonExtra.w`) and add open-flat lying snow via `seasonSnowOnFlat(1.0 - s, s)` (guarded by `materialId != 0u && frame.season.z > 0.0` so water stays snow-free, steep cliffs stay dark, and neutral `frame.season.z == 0.0` takes the fast early-out bit-identically).
  - Added `surfaceApplyDryGrass(albedo: sm_v3, slope: f32, materialId: u32) -> sm_v3`, tinting flat/rolling grassland (`materialId == 2u`, `1 - smoothstep(0.20, 0.42, slope)`) toward luma-matched straw via `seasonDryTint` when `frame.season.w > 0.0` (skipped at neutral with zero tint math; works identically under both `f32` and `shader-f16`).
  - Wired `surfaceApplyDryGrass` into `evaluateTerrainSurfaceGrad` before far canopy and snow blending.
- **CPU mirrors (`packages/render/src/terrain/materials/weights.ts` & `index.ts`):**
  - Extended `computeSnowFactor(..., season?)` to mirror `surfaceSnowFactor` verbatim (100% backwards-compatible when `season` is omitted or neutral).
  - Added `applySeasonDryGrass`, `computeEffectiveSnowLineM`, `computeTerrainSnowAltitudeThresholdM`, `hasSeasonLyingSnow`, and `TERRAIN_SNOW_BAND_BELOW_M = 90` so CPU callers, placement logic, and `TerrainPass` bucket flags share one exact source of truth.
- **Surface preview & terrain pass (`packages/render/src/terrain/materials/preview-shader.ts` & `packages/render/src/terrain/pass.ts`):**
  - Composed `SEASON_LOOK_TERRAIN_MIRROR_WGSL` right after `FRAME_UNIFORMS_WGSL` in `SURFACE_PREVIEW_WGSL` and `buildTerrainShaderWgsl` (`f32` and `shader-f16`).
  - Wired `surfaceApplyDryGrass` into `evaluateTerrainSurfaceFar` (far terrain along the arch) and added a zero-cost-at-neutral seasonal dry-grass / snow overlay to `TERRAIN_NORMAL_M1_ROTATED` (`fsM1` fallback without touching `@group(3)`).
  - Added `TerrainPass.prepareFrameUniforms` (syncing `this.#seasonLook` from `inputs.season` with zero allocations), `setSeasonLook`, `effectiveSnowLineM`, and `snowAltitudeThresholdM`.
  - Updated `#prepareDraws` so `snowAltThresholdM` tracks `computeTerrainSnowAltitudeThresholdM(snowLineM, this.#seasonLook)` and `TILE_BAND_FLAG_SNOW` (`TER_HAS_SNOW`) activates when either `hasSeasonLyingSnow(this.#seasonLook)` is true, `TILE_LAYER_FLAG_SNOW_MAT` is set, or `maxH > snowAltThresholdM` — with **zero terrain tile re-uploads** across season transitions.
- **Tests:**
  - `packages/render/src/terrain/materials/materials.test.ts`: CPU mirror tests for neutral invariance, moving snow line, flat lying snow vs dark cliffs/water, luma-preserving dry grass tint, and NaN guards.
  - `packages/render/src/terrain/pass-lifecycle.test.ts`: `f32`/`f16` WGSL composition checks, `prepareFrameUniforms` / `setSeasonLook` threshold synchronization, `TER_HAS_SNOW` bucket activation, and strict `0` tile uploads across neutral -> winter -> lowered snow line -> dry summer -> neutral transitions.
  - `packages/render/src/terrain/materials/materials.browser.test.ts`: GPU-vs-CPU compute parity across neutral, deep winter (`snow=0.9, snowLineShiftM=-350`), and dry summer (`dry=1.0, snowLineShiftM=+250`), plus `SURFACE_PREVIEW_WGSL` pixel checks (neutral bit-exact, deep winter flat whitening, dry summer straw warmth).

## Verification

- Targeted Node tests (`src/terrain/materials/materials.test.ts`, `src/terrain/pass-lifecycle.test.ts`): `2/2` files, `39/39` tests PASS in `566 ms`.
- Off-GPU `pnpm check --strict --browser=none` on `3af538ccb` (merged `origin/main` `a9c3f892d`): `pnpm check passed on 3af538ccb in 20 s` (`19/19` repo checks incl. `wgsl`, `determinism`, `layers`, `exports`, `pr-quality-guards`; `@arcward/render` lint, typecheck, `317/317` files / `2,295/2,295` Node tests; `@arcward/web` lint, typecheck, `352/352` files / `2,136/2,136` Node tests, `vite build` PASS).
- Real-GPU Metal 3 verification (`materials.browser.test.ts`, `pass.browser.test.ts`, `surfaces-wiring.browser.test.ts`, GPU timing + far-arch snow edge visual check, and full `TURBO_FORCE=true pnpm check --strict`): pending `PR #5240` merge + `[chromium-slot]` turn (`needs-gpu-check`).
