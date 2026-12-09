# 2026-12-09 — High-Altitude Flying Water Realism & Bathymetry Upgrade (`packages/render/src/water/`)

**Tool / Model:** Antigravity (`gemini-4-neon`)  
**Branch:** `antigravity/feat-render-water-flying-bathymetry`

## What Changed

Upgraded `packages/render/src/water/` (`water.wgsl` + pure CPU math mirrors in `math.ts`) to elevate high-altitude (`300–1,500 m` AGL) lakes, bays, and open seas while preserving 100% eye-level invariance (`<= 40 m` above water surface), `#2380` dusk shoreline foam attenuation & calm SSR smoothing, and `#2364` `shader-f16` Metal 3 optimization with zero extra render passes or uniform bytes:

1. **Altitude-Gated Multi-Scale Swell Normals (`water.wgsl`, `evaluateMacroSwell`, `evaluateSurfaceDetail`, `evaluatePrepassWaterNormal`):**
   - Computes exact height above the water surface (`camAboveWater = max(-camRelPos.z, 0.0)`, `flyFactor = smoothstep(40.0, 320.0, camAboveWater)`) so eye-level shoreline and highland-lake views (`<= 40 m` above water) remain 100% bit-exact.
   - When flying (`flyFactor > 0.001`), tightens mip over-blurring (`mipScale = mix(1.0, 0.52, flyFactor)`), adds a 3rd non-orthogonal exact integer-harmonic octave `(3, -2) / 4096` & `(2, 3) / 4096` (bit-continuous across `ts0 = 0` and every `4096 m` tile wrap, breaking up high-altitude grid tiling), boosts macro swell normal relief (`1.0 + 0.65 * flyFactor`), and matches the boost cleanly in `evaluatePrepassWaterNormal`.
2. **Depth/Bathymetry-Driven Shallow-Turquoise -> Deep-Cobalt Absorption Gradient (`water.wgsl`, `math.ts`):**
   - Zero extra texture fetches: uses per-fragment `depthM` to tint coastal shoals/shelves (`0.25..16 m`) toward luminous turquoise (`0.58, 1.36, 1.30`) and deep basins/open ocean (`5.5..34+ m`) toward rich deep cobalt-sapphire (`0.26, 0.54, 0.92`, `deepLuma = 0.56`), with subtle high-altitude deep-basin Fresnel moderation (`fresnelAlt`) to prevent flat pale baby-blue washout.
   - Exported matching pure CPU mirrors `WATER_FLY_ALT_START_M`, `WATER_FLY_ALT_FULL_M`, `waterFlyingAltitudeFactor()`, and `waterBathymetryScale()` in `math.ts`.
3. **Crisp Grazing Sun-Glint Fresnel Sparkle (`water.wgsl`):**
   - Adds a tighter high-altitude facet specular lobe (`sparkleRough` in `[0.032, 0.09]`) weighted by Fresnel, grazing view angle, and swell crest height (`foamNoise`), capped cleanly (`<= 20.0`, WCAG calm, zero extra fetches).
4. **Subtle Wind-Driven Distant Whitecap Breakup (`water.wgsl`):**
   - On open seas (`1.0x`) and large lakes (`0.45x`) past `140 m` and `depthM > 1.5 m`, generates sparse wind-driven whitecap flecks from `frame.wind.xy`, `waveEnergy`, `foamNoise`, and swell slope (`N.xy`), routed through `#2380`'s `foamIrrad` so dusk/night whitecaps dim naturally alongside shoreline foam.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS** (`14/14` checks incl. `wgsl`, `exports`, `content-manifest`)
- `biome check packages/render/src/water/`: **PASS** (`14` files, `0` issues)
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS** (`0` errors)
- `@arcward/render` Node Vitest `src/water/`: **5/5 files, 36/36 tests PASS** (`1.56 s`, all `#2380` dusk foam / calm SSR and `#2364` `shader-f16` assertions green)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`chromium-isolated`, `shader-f16` active) `src/water/pass.browser.test.ts`: **1/1 file, 4/4 tests PASS** (`warm frame CPU = 0.072 ms`, `0` WebGPU validation errors; `600 m` AGL `clear-teal` shallow `2.5 m` shelf `RGB = 144.3 / 203.0 / 194.4` vs deep `38 m` cobalt ocean `RGB = 21.6 / 64.6 / 92.7`).
