# 2026-12-09 — Fix Flying Draw Distance: Far-Forest Canopy Continuity, Altitude-Adaptive Terrain LOD & Shallow-Bay Clearance

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/fix-flying-draw-distance-terrain`
- **Track:** Flying Draw Distance Strike Team — Track B (`packages/render/src/terrain/**` + `packages/render/src/horizon-skirt/**`, triggered by Paul's live flying playtest feedback `#2983`/`#2987`)

## Root Causes Diagnosed

1. **Abrupt dark-ground forest cutoff past ~500 m:** `ProvinceSurfaceSet` (`packages/render/src/terrain/materials/provinces.ts`) only packed soil/moss/rock/snow tints into `SurfaceMaterialUniforms`, and `evaluateTerrainSurfaceFar` (`pass.ts`) + `terrain-material.wgsl` shaded far forested land with flat forest-floor moss/soil colors whose macro breakup died at `8.5 km` (`5 km` for normal relief). Beyond the 3D/impostor forest skirt, wooded provinces turned into bare flat ground instead of continuing the province's alien canopy palette.
2. **Mid-range shallow-bay horizontal striping / Z-fighting:** When `WaterPass` suppressed flat M1 water (`suppressBefore = 14 km`), shallow submerged bay vertices (`-0.02..-0.3 m`) remained nearly coplanar with `WaterPass`'s `h = 0` plane across coarse mid-range terrain quads (`500..2,000 m`), AND `OverviewSkirtPass` (`skirt.wgsl`, `innerM = 256 m`, `biasM = 18 + 0.008 * r`) could poke above deep carved nearshore bay floors (`< -22 m`) inside `1.6 km`.
3. **Altitude-blind terrain LOD multiplier:** `computeLodMultiplier` (`select.ts`) ignored camera altitude (`aglM`), keeping walking-tuned split ranges when flying at `100–1,200 m` AGL.

## Changes

- **`packages/render/src/terrain/materials/provinces.ts`:** Derive `canopyColorA`, `canopyColorB`, `canopyStrength`, and `canopyMaxAltM` per province directly from `@arcward/content` `plantSpecies()` trees (weighted by `densityPerHa * avgHeight * crownMul` and calibrated to volumetric self-shadowed canopy mass). Pack `canopyColorA`/`canopyColorB` at vec4 `27..28` (`SURFACE_UNIFORMS_BYTES = 464`, preserving `SURFACE_META_BYTE_OFFSET = 176`).
- **`packages/render/src/terrain/terrain-material.wgsl` & `packages/render/src/terrain/pass.ts`:**
  - Add shared zero-texture-tap `applyFarForestCanopy(...)` called by both `evaluateTerrainSurfaceGrad` (`260..530 m`) and `evaluateTerrainSurfaceFar` (`>= 530 m`) for C1-continuous forest canopy continuity from `260 m` out to `24 km` (`16 m` crowns, `64 m` groves, `256 m` stands — all exact power-of-two divisors of `4096 m` periodic wrap — plus soft crown-bump shading out to `18 km`). Strictly a no-op for `d <= 260 m`, beaches, cliffs, snow, and water.
  - Extend analytical macro geological weathering out to `24 km` (adding a `256 m` massif octave) and ridge normal relief out to `16 km` across both near and far surface shaders.
- **`packages/render/src/terrain/select.ts`:** Extend `computeLodMultiplier(quality, viewportHeight, fovRad, aglM = 0)` to smoothly boost CDLOD split multiplier up to `+18%` (`high`, cap `5.8`) / `+12%` (`low`, cap `4.95`) across `25..350 m` AGL while keeping walking (`<= 25 m`) bit-identical and passing the exact same `baseLodC` into both WASM and TS selectors (strict `maxTiles` cap & `2:1` balance preserved).
- **`packages/render/src/terrain/terrain.wgsl`:** Add smooth distance-scaled grazing depth clearance (`bayClearanceM`: `0 m` inside `180 m` -> `0.65 m` at `1.2 km` -> `2.5 m` at `5 km`) for suppressed submerged bay vertices (`r < waterLevel`) while leaving near-field refraction/diving (`<= 180 m`) and dry coastlines (`r >= waterLevel`) bit-identical.
- **`packages/render/src/horizon-skirt/skirt.wgsl`:** Add nearshore `nearWaterSinkM` (`120 m` fading out across `1.4..4.2 km` on water-tagged skirt vertices) so the polar skirt never pokes through carved bay seabeds, plus subtle slope-driven far land relief harmonization beyond `24 km`.
- **Tests:** Updated `pass-lifecycle.test.ts`; added unit coverage in `materials.test.ts` and `select.test.ts`; added real-WebGPU regression test in `ocean-seam.browser.test.ts`.

## Verification

- `biome check packages/render/src/terrain packages/render/src/horizon-skirt`: **PASS** (`53` files checked, `0` issues).
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS** (`0` errors).
- `node tools/check/src/cli.ts`: **PASS** (all `14` repo checks including `wgsl`, `exports`, `content-manifest`).
- `@arcward/render` Node Vitest (`src/terrain/`, `src/horizon-skirt/`): **PASS** (`15/15` files, `105/105` tests in `1.52 s`; `selectTilesInto` WASM `0.1295 ms`, coastal bake `0.124 ms`).
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`chromium-isolated`: `ocean-seam`, `pass`, `water-glint`, `surfaces-wiring`, `materials`, `horizon-skirt/pass`): **PASS** (`6/6` files, `31/31` tests; `terrain golden: 0 of 9216 pixels differ`, `horizon-skirt encodeMs = 0.007 ms`, shallow bay `-0.05 m -> -0.385 m` grazing clearance verified, far `bloom-downs` canopy crimson/magenta shift verified).
