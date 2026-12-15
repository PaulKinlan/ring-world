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

## Verification

- **Unit tests:** `packages/render/src/terrain/pass-lifecycle.test.ts` (`28/28`), `materials/materials.test.ts` (`17/17`), `materials.test.ts` (`6/6`).
- **Visual reference baseline comparison (`env -u CI pnpm --filter @arcward/tool-bench test:browser`, `apple · metal-3`):** `17/17` passed (`15.58 s`), all 7 scenes `<= 1.68%` (`< 2.5%`):
  - `ref-first-light`: `0.02%` (`13/57600 px`, `mean Δ=0.18`)
  - `ref-from-the-ridge`: `1.24%` (`717/57600 px`, `mean Δ=0.67`)
  - `ref-high-day`: `1.68%` (`968/57600 px`, `mean Δ=1.91`)
  - `ref-into-the-ground`: `1.38%` (`793/57600 px`, `mean Δ=1.85`)
  - `ref-into-the-star`: `1.20%` (`689/57600 px`, `mean Δ=0.86`)
  - `ref-long-dusk`: `0.04%` (`23/57600 px`, `mean Δ=0.18`)
  - `ref-under-the-plate`: `1.28%` (`740/57600 px`, `mean Δ=1.81`)
- **Paired BAAB Apple Metal 3 hardware benchmarks (`--headless`, `A = origin/main`, `B = HEAD`):**
  - `macbook-coastal-low` (`low`): `gpu.terrain` `3.599 -> 3.065 ms` (`-0.534 ms`, `-14.83%`); `gpu.frame` `7.455 -> 4.700 ms` (`-2.755 ms`)
  - `macbook-coastal-high` (`high`): `gpu.terrain` `5.141 -> 5.205 ms` (`+0.064 ms`, `+1.24%`); `gpu.frame` `11.578 -> 11.736 ms` (`+0.158 ms`, `<= 12 ms`)
  - `ref-high-day` (`high`): `gpu.terrain` `3.389 -> 3.445 ms` (`+0.056 ms`, `+1.65%`); `gpu.frame` `9.138 -> 9.125 ms` (`-0.013 ms`)
  - `ref-into-the-ground` (`high`): `gpu.terrain` `5.714 -> 5.534 ms` (`-0.180 ms`, `-3.15%`); `gpu.frame` `8.915 -> 8.124 ms` (`-0.791 ms`)
- **Stage 2 strict (`pnpm check --strict`):** run on final commit.
