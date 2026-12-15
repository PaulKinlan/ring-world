# 2026-12-15 — feat(render/terrain): separate micro-cavity AO and upgrade land specular to Schlick Fresnel/GGX + wet-shore sky sheen (#6327)

**Issue:** `#6327`
**Author:** `[antigravity render-taa]`
**Base commit:** `95e5477d8`

## Summary

1. **Separated micro-cavity AO from terrain albedo (`packages/render/src/terrain/terrain-material.wgsl`, `surface-helpers.wgsl`, `shader-compose.ts`):**
   - Added `cavityAo: f32` to `SurfaceMaterialResult` (`terrain-material.wgsl`, initialized cleanly to `1.0` on early-out and `evaluateTerrainSurfaceFar` in `surface-helpers.wgsl`).
   - Removed direct multiplication of `cA`/`cB`, `c0..c3`, and `snowCav` from surface `albedo` inside `evaluateTerrainSurfaceGrad` and emitted blended `cavityAo` instead.
   - Updated `TERRAIN_LIT_COLOR_HOOKED` (`shader-compose.ts`) to combine `let occ = ao * cavityAo;`, applying full `occ` to `hemi` + `envSpec`, `mix(1.0, occ, 0.75)` to `spec`, and `mix(1.0, cavityAo, 0.25)` to direct sun `diffuse` (`0` extra texture fetches).
2. **Schlick Fresnel + GGX land specular & wet-shore sky sheen (`packages/render/src/terrain/terrain.wgsl`):**
   - Replaced Blinn-Phong `landSpec` with energy-conserving `F0 = 0.04` Schlick Fresnel + normalized GGX (`f32` denominator matching `waterSpec` for Metal 3 `shader-f16` safety) + height-correlated Smith visibility.
   - Added zero-tap analytical grazing sky-horizon Fresnel sheen (`envSpec`, matching distant sky zenith/horizon tint) gated on `roughness < 0.45` (`surfWetShore` `0.16`, damp stone, foundation `0.35`, snow/ice).

## Verification

- Shader composition & unit tests: `packages/render/src/terrain/pass-lifecycle.test.ts`, `materials/materials.test.ts`.
- Stage 1 (`pnpm check --strict --browser=none`) and Stage 2 (`pnpm check --strict`, `17/17` visual refs `< 2.5%`, live Metal 3 `gpu.terrain` budget): pending runs on branch commit.
