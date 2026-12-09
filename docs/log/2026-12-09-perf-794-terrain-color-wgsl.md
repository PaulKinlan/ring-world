# Session Log: Bare-`/` `TerrainPass` Color Shading & Surface WGSL Optimization (#794, #736)

**Agent / Model:** Antigravity (`render-taa`, `gemini-flash-next`)  
**Branch:** `antigravity/perf-794-terrain-color-wgsl`  
**Date:** 2026-12-09  

## Scope & Owned Files

Optimized bare-`/` default-on `TerrainPass` color shading across both M1.5 hybrid province surfaces (`surfaces: true`) and M1 fallback (`surfaces: false`), strictly inside the owned files:

- `packages/render/src/terrain/terrain.wgsl`
- `packages/render/src/terrain/terrain-material.wgsl`
- `packages/render/src/terrain/pass.ts`
- `packages/render/src/terrain/pass-lifecycle.test.ts`
- `docs/log/2026-12-09-perf-794-terrain-color-wgsl.md`

Excluded files (`cache.ts`, `select.ts`, `pass.browser.test.ts`, `packages/render/src/index.ts`, `packages/core`, `pnpm-lock.yaml`) were left untouched.

## What Changed & Why

1. **`fsM1` vs `fs` Pipeline Specialization (`packages/render/src/terrain/pass.ts`)**
   - Added a dedicated `@fragment fn fsM1` entry point inside `buildTerrainShaderWgsl()` for `surfaces: false` draws (`'terrain'` and `'terrain.equal'`), avoiding compilation of `evaluateTerrainSurfaceGrad` VGPRs when M1 shading is active.
   - Routed `surfaces: true` draws (`setSurfacesEnabled(true)`) cleanly to `'terrain.surfaces'` / `'terrain.surfaces.equal'` (`fs`) with zero runtime pipeline allocations on mode toggles.
   - Preserved `'terrain'` / `'terrain.equal'` pipeline labels for default `surfaces: false` `TerrainPass` instances and kept `buildTerrainShaderWgsl()` backward-compatible for all shader-contract tests.

2. **Ocean Early-Out & Redundant Math Removal (`packages/render/src/terrain/terrain.wgsl`, `packages/render/src/terrain/pass.ts`)**
   - Moved `distM` / `shoreWater` computation ahead of `sampleMatFootprint` / `slopeTex` lookups (immediately after `fwidth(rawSignedH)` so derivatives stay in uniform control flow), skipping footprint/slope/morph parent lookups when `shoreWater >= 0.9999 && suppressFrac <= 0.0`.
   - Short-circuited morph parent `pIsWater` evaluation with `dot(pDiffRgb, pDiffRgb) < 0.0064`.
   - Gated land Blinn-Phong `pow(ndoth, shininess)` on `shoreWater < 0.999`.
   - Dropped redundant `normalize()` on already unit-length cylindrical water normal `vec3<f32>(-sinTheta, 0.0, cosTheta)`.
   - Gated `TERRAIN_NORMAL_HOOKED` (`if (surfaceMat.flags.x > 0.0 && shoreWater <= 0.5)`) and early-returned `0.0` from `terrainSurfaceMoisture` when `heightAboveWaterM >= 12.0 || localNz <= 0.65`.

3. **Planar-First Layer Sampling & Surface Material Fast Paths (`packages/render/src/terrain/terrain-material.wgsl`)**
   - Split Z-only planar sampling into `surfaceSamplePlanarTap(...)` returning `SurfaceTap` (avoiding X/Y triplanar expansion across all 4 base layers + snow) and ran 3-axis `surfaceSampleLayer(...)` only in a single `if (triFactor > 0.004)` branch on the dominant layer (`>= 0.18`).
   - Guarded minor-layer macro sampling in `surfaceSampleLayer` (`activeWeight < 0.18`).
   - Added early exits in `surfaceSnowFactor` (`materialId != 4u && heightM <= snowLineM - 90.0`) and `surfaceLayerWeights` (`heightM > 550.0` for `highRock`; `wetRaw > 0.001` for `wet`/`dryAtten`).
   - Hoisted `fineWeight`/`macroW` into `if (useMacro)` in `surfaceSamplePlanar`, simplified `sampleMacroHr && !useFine` weight (`macroW * 0.88`), and decoded rotated macro normals directly to signed `[-1, 1]` without `[0, 1]` roundtrip.
   - Gated `surfaceStrataTint` (`5x sin`) on `rockExposure > 0.001`, gated `geoVis` smoothsteps on `d > 70.0 && d < 8500.0` (plus crag-normal skip for `d >= 5000.0`), and inlined already-normalized cylinder rotation at the end of `evaluateTerrainSurfaceGrad` and `evaluateTerrainSurfacePrepassGrad`.

4. **Rejected Hypotheses (Measured on Apple Metal 3 & Reverted)**
   - Indexing `tapN[li]` arrays and widening `VOut` with extra `@location(7)/(8)` (`440k` vertices): regressed `+20%..+40%` on Metal 3 due to scratch spills and vertex attribute pressure.
   - Passing a 15-float `SurfacePlanarTap` helper struct across all 4 layers: regressed `+6.8%` from VGPR bloat (`SurfaceTap` scalar split won cleanly instead).
   - Multi-axis `for (var ax = 0u..2u)` loop inside `surfaceSampleLayer`: `+4.5%` slower than unrolled planar/triplanar paths.
   - Early ocean return inside `fsPrepass`: regressed `+1.2%` on `close-ridge` prepass due to divergence.

## Apple Metal 3 GPU Measurements & `rgba16float` Parity

Measured on headless Chromium (`channel: 'chromium'`, Apple Metal 3, `validation=null`, `pageErrors=0`, `stream=13` `/assets/surfaces/*` layers):

### Sustained Probe (`probe-terrain-metal3.ts --compare`, `p50 / p95 ms`)

| Resolution & Mode | Prepass Before -> After | Color Before -> After | Delta (Color) |
| --- | --- | --- | --- |
| `1080p` `surfaces:close+prepass` | `0.5494 -> 0.5275 ms` | `1.2240 -> 1.1135 ms` | **`-9.0%`** |
| `1080p` `surfaces:shore+prepass` | `0.2584 -> 0.2562 ms` | `0.9017 -> 0.8805 ms` | **`-2.4%`** |
| `1080p` `m1-detail:close+pp` | `0.3749 -> 0.3713 ms` | `0.5774 -> 0.5666 ms` | **`-1.9%`** |
| `1080p` `m1-detail:shore+pp` | `0.2537 -> 0.2455 ms` | `0.4529 -> 0.4415 ms` | **`-2.5%`** |
| `1440p` `surfaces:close+prepass` | `0.8721 -> 0.8914 ms` | `1.9526 -> 1.8722 ms` | **`-4.1%`** |
| `1440p` `surfaces:close-nopp` | `—` | `1.7061 -> 1.6601 ms` | **`-2.7%`** |
| `1440p` `surfaces:shore+prepass` | `0.3918 -> 0.4382 ms` | `1.3582 -> 1.3687 ms` | `+0.8%` |
| `1440p` `m1-detail:close+pp` | `0.6125 -> 0.5423 ms` | `0.9839 -> 0.9169 ms` | **`-6.8%`** |
| `1440p` `m1-detail:shore+pp` | `0.4153 -> 0.3888 ms` | `0.7135 -> 0.6716 ms` | **`-5.9%`** |

*(Calibrated 1-pass-per-submit ABBA on `1440p` `surfaces:close+pp` `DepthEqual`: `1.1498 -> 1.0812 ms`, **`-6.0%`** p50 / `min 1.1079 -> 1.0751 ms`.)*

### `rgba16float` Pixel Parity (`480x270` vs Saved Pre-Edit Baseline)

- `close:surfaces-high`: `bitDiffs=195`, `maxAbsDiff=0.000488`, **`diff(>0.001)=0.0000%`**
- `shore:surfaces-high`: `bitDiffs=278`, `maxAbsDiff=0.000244`, **`diff(>0.001)=0.0000%`**
- `close:m1-detail-high`: **`bitDiffs=0`, `maxAbsDiff=0.000000`, `diff(>0.001)=0.0000%`**
- `shore:m1-detail-low`: **`bitDiffs=0`, `maxAbsDiff=0.000000`, `diff(>0.001)=0.0000%`**

## Verification Summary

- `chromium-isolated` Terrain suites (`6/6`, `27/27` PASS in `6.55s`): `pass.browser.test.ts` (`18/18`, golden `0/9216` differ), `surfaces-wiring.browser.test.ts` (`2/2`), `water-glint.browser.test.ts` (`2/2`), `ocean-seam.browser.test.ts` (`2/2`), `queue.browser.test.ts` (`1/1`), `materials/materials.browser.test.ts` (`2/2`).
- `biome check`, `@arcward/render` `tsc --noEmit`, `node tools/check/src/cli.ts`, `@arcward/render` Node Vitest (`129/129`, `857/857`), `turbo run typecheck lint --affected` (`8` packages), and `@arcward/web build` (`676ms`): all PASS.
