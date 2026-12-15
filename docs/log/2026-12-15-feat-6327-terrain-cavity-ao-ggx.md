# 2026-12-15 — feat(render/terrain): separate micro-cavity AO and upgrade land specular to Schlick Fresnel/GGX + wet-shore sky sheen (#6327)

**Issue:** `#6327`
**Author:** `[antigravity render-taa]`
**Base commit:** `95e5477d8` (merged with `origin/main@a45ab5809`)

## Summary

1. **Separated micro-cavity AO from terrain albedo (`packages/render/src/terrain/terrain-material.wgsl`, `surface-helpers.wgsl`, `shader-compose.ts`):**
   - Added `cavityAo: f32` to `SurfaceMaterialResult` (initialized cleanly to `1.0` on neutral early-out and `evaluateTerrainSurfaceFar` in `surface-helpers.wgsl`).
   - Removed direct multiplication of `cA`/`cB`, `c0..c3`, and `snowCav` from surface `albedo` inside `evaluateTerrainSurfaceGrad` and emitted blended `cavityAo` instead.
   - Updated `TERRAIN_LIT_COLOR_HOOKED` (`shader-compose.ts`) to combine `let occ = ao * cavityAo;`, applying full `occ` to `ambBase`, `mix(1.0, occ, 0.75)` to `spec`, and `mix(1.0, cavityAo, 0.25)` to direct sun `diffuse` (`0` extra texture fetches).
2. **Schlick Fresnel + GGX land specular & wet-shore sky sheen (`packages/render/src/terrain/terrain.wgsl`):**
   - Replaced Blinn-Phong `landSpec` with energy-conserving `F0 = 0.04` Schlick Fresnel (`roughness`-attenuated grazing `F90` for dry matte turf/soil), Beckmann-equivalent GGX lobe (`a = clamp(mix(0.10, 0.28, r2Spec) + ...)` with single `f32` reciprocal for Metal 3 `shader-f16` precision), and Smith-Schlick visibility (`kG = clamp(r * 0.35 + 0.12, 0.15, 0.48)`).
   - Added zero-tap analytical grazing sky-horizon Fresnel sheen (`envSpec`, matching sky zenith/horizon tint) gated on `roughness < 0.45`.
   - Folded `envSpec` into `ambBase = shadedAlbedo * hemi + envSpec` before `ambientAt`/`shadowAt` (`shader-compose.ts`) so `roughness`, `sinTheta`/`cosTheta`, `invDist`, `shadedAlbedo`, and `hemi` all die before texture fetches — cutting Metal 3 `macbook-coastal-high` `gpu.terrain` delta from `+0.734 ms` (`+14.71%`) down to `+0.064 ms` (`+1.24%`).
   - Kept `TERRAIN_LIT_COLOR_ANCHOR` intact in `terrain.wgsl` for `terrain-clipmap/terrain-shader.ts`, and preserved `TERRAIN_LAND_SPEC_M1` + `TERRAIN_LIT_COLOR_M1_HOOKED` exclusively on legacy M1 `fsM1` (`surfaces: false`) in `shader-compose.ts` so legacy M1 golden baselines (`groundcover`, `waterfalls`) remain exact while all `terrain.surfaces` (`fs`, `fsSurfacesFar`) and `terrain-clipmap` paths receive the GGX + `cavityAo` + `envSpec` upgrade.

## Verification

- **Unit & focused browser tests:** `packages/render/src/terrain/pass-lifecycle.test.ts` (`28/28`), `terrain-clipmap/terrain-planner.test.ts` (`5/5`), `groundcover/pass.browser.test.ts` golden, `waterfalls/pass.browser.test.ts` golden (`1.90% < 2.0%`), `terrain-clipmap/terrain-pass-clipmap.browser.test.ts` (`1/1`), `digging/pass.browser.test.ts` (`7/7`), `terrain/rim-edge.browser.test.ts` (`1/1`).
- **Visual reference baseline comparison (`env -u CI pnpm --filter @arcward/tool-bench test:browser`, `apple · metal-3`):** `17/17` passed (`15.61 s`), all 7 scenes `<= 1.36%` (`< 2.5%`):
  - `ref-first-light`: `0.02%` (`13/57600 px`, `mean Δ=0.18`)
  - `ref-from-the-ridge`: `1.24%` (`717/57600 px`, `mean Δ=0.67`)
  - `ref-high-day`: `1.09%` (`626/57600 px`, `mean Δ=1.30`)
  - `ref-into-the-ground`: `1.36%` (`784/57600 px`, `mean Δ=1.74`)
  - `ref-into-the-star`: `0.17%` (`98/57600 px`, `mean Δ=0.26`)
  - `ref-long-dusk`: `0.04%` (`23/57600 px`, `mean Δ=0.18`)
  - `ref-under-the-plate`: `1.36%` (`785/57600 px`, `mean Δ=1.80`)
- **Paired BAAB Apple Metal 3 hardware benchmarks (`--headless`, `A = origin/main`, `B = HEAD`):**
  - `macbook-coastal-low` (`low`): `gpu.terrain` `3.599 -> 3.065 ms` (`-0.534 ms`, `-14.83%`); `gpu.frame` `7.455 -> 4.700 ms` (`-2.755 ms`)
  - `macbook-coastal-high` (`high`): `gpu.terrain` `5.141 -> 5.205 ms` (`+0.064 ms`, `+1.24%`); `gpu.frame` `11.578 -> 11.736 ms` (`+0.158 ms`, `<= 12 ms`)
  - `ref-high-day` (`high`): `gpu.terrain` `3.389 -> 3.445 ms` (`+0.056 ms`, `+1.65%`); `gpu.frame` `9.138 -> 9.125 ms` (`-0.013 ms`)
  - `ref-into-the-ground` (`high`): `gpu.terrain` `5.714 -> 5.534 ms` (`-0.180 ms`, `-3.15%`); `gpu.frame` `8.915 -> 8.124 ms` (`-0.791 ms`)
- **Stage 2 strict (`pnpm check --strict`):** run on final commit.
