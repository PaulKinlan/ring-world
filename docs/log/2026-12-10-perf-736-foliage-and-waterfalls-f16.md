# 2026-12-10 — Metal 3 `shader-f16` Optimization for `vegetation-look/foliage.wgsl` and `waterfalls/waterfalls.wgsl` (`Refs #736`)

- **Agent / tool:** Antigravity (`render-terrain`)
- **Branch:** `antigravity/perf-736-foliage-and-waterfalls-f16`
- **Issue:** `Refs #736` (Apple Silicon / Metal 3 half-precision WGSL register-pressure reduction)

## What changed

### 1. `packages/render/src/vegetation-look/` (`foliage.wgsl`, `foliage.ts`, `index.ts`, `preview-shader.ts`)
- Added alias declarations `alias fl16 = f32; alias fl16v3 = vec3<f32>;` in `foliage.wgsl` so raw `FOLIAGE_WGSL` callers (`trees`, `groundcover`, `vegetation-look` default f32 path) compile unchanged.
- Exported `FOLIAGE_F16_ALIASES_F32`, `FOLIAGE_F16_ALIASES_F16`, `buildFoliageWgsl(useF16)`, `FOLIAGE_F16_WGSL`, `buildVegetationLookWgsl(useF16)`, `VEGETATION_LOOK_F16_WGSL`, and `buildVegetationPreviewWgsl(useF16)`.
- Converted half-precision-safe color, tint, coverage, and weighting arithmetic in:
  - `foliageClumpDetail` (`macroGain`, `microGain`, `tipMask`, `tipTint`, `outAlbedo`, `thickDelta`), while keeping `detailPos`, `foliageNoise3FiniteDiff`, `distM` fades, and `foliageSafeNormalize` in `f32`.
  - `foliageTransmissionTint` (`ratioH`, `warmthH`, `filtered`, `shift`).
  - `farForestTerrainColor` (`grazing`, `apparentCover`, `luma`, `distCalm`, `calmed`, `cavityTrap`, `macroCanopy`, final `mix`).
  - `shadeFoliage` (via `buildFoliageWgsl(true)` snippet replacement `SHADE_FOLIAGE_F32_SNIPPET` -> `SHADE_FOLIAGE_F16_SNIPPET`, leaving raw `foliage.wgsl` lines intact for existing source-parity checks): wrap diffuse, subsurface back-scatter, and grazing cuticle sheen use `fl16` / `fl16v3` while keeping `inverseSqrt(max(1.1225 + 0.7 * ndotl, 1e-10))`, `hLen2`, and the final `* safeSun` radiance scale in `f32`.
- Guarded `f16` color inputs with ordered finite clamps (`select(vec3<f32>(0.0), v, v >= vec3<f32>(0.0))` and `min(..., 16384.0)`): worst-case `16384.0 * 1.32 + 0.03 = 21626.91 < 65504.0` (zero `NaN` / `+Inf` risk under Metal 3 fast-math).

### 2. `packages/render/src/waterfalls/` (`waterfalls.wgsl`, `pass.ts`)
- Extended the existing `wf16` / `wf16v2` alias set with `alias wf16v3 = vec3<f32>;` (`vec3<f16>` in `buildWaterfallsShaderWgsl(true)`), keeping `RIBBON_FRESNEL_F32_SNIPPET -> RIBBON_FRESNEL_F16_SNIPPET` and all existing `pass.test.ts` invariants intact.
- Added ordered Metal 3 fast-math-safe `wfSafeH3(v, maxVal)` (`select(0, v, v >= 0)` + `min(..., maxVal)`).
- Expanded `shader-f16` coverage across:
  - `vnoise2GradW` fractional interpolation & gradient blending (keeping `floor(p)` and `hash21W` in `f32`) and `fbm2W` octave accumulation.
  - `wfRainbowBell`, `evalMistRainbow`, and `evalWarmMistRim`.
  - `fsRibbon` wet-rock tint and ribbon foam/aeration/body/backlit/alpha shading (clamping `waterLook`, `foamLook`, `foamGain` to `4.0` and `starCol`, `skyAmbient`, `spec` to `256.0` -> worst-case `f16` intermediate `18145 < 65504`; GGX `a2`/`dDenom`/`D` and `wfClampHdr` remain in `f32`).
  - `fsVolume` per-step billow/density blend and post-loop `mistBaseCol` shading (preserving `var accumWeight: f32 = 0.0;` and `let accumLight = mistBaseCol * accumWeight;` in `f32`).
  - `fsBillboard` cloud density, top highlight, and final lit color sum.

## Tests & Verification

### Off-GPU checks (recorded prior to `[gpu-lock]` browser pass)
- `pnpm exec biome check --write --vcs-enabled=false packages/render/src/vegetation-look/ packages/render/src/waterfalls/pass.ts packages/render/src/waterfalls/pass.test.ts`: PASS (`0` errors).
- `pnpm --filter @arcward/render run typecheck`: PASS (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 src/vegetation-look/vegetation-look.test.ts src/waterfalls/pass.test.ts`: PASS (`2 passed (2)` files, `31 passed (31)` tests across 10 repeats).
- `pnpm --filter @arcward/render run test:node`: PASS (`294 passed (294)` files, `2043 passed (2043)` tests).
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`17/17` repo checks including `wgsl`).
- `pnpm check --browser=none`: PASS in `20 s` (`17/17` repo checks, `@arcward/render` lint/typecheck/build/`test:node`, `@arcward/web` typecheck/build/`test:node` `255/255` files / `1469/1469` tests).

### Real GPU / Chromium WebGPU check (`[gpu-lock]`, Apple Metal 3 `shader-f16`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/vegetation-look/vegetation-look.browser.test.ts src/waterfalls/pass.browser.test.ts`: PASS (`2 passed (2)` files, `10 passed (10)` tests in `2.20 s`):
  - `src/vegetation-look/vegetation-look.browser.test.ts` (`3/3`, `370 ms`): real WebGPU `shader-f16` pipeline compilation verified for `buildVegetationLookWgsl(true)` (`foliageClumpDetail` + `shadeFoliage` + `farForestTerrainColor`) and `buildVegetationPreviewWgsl(true)`.
  - `src/waterfalls/pass.browser.test.ts` (`7/7`, `1174 ms`): `golden src/waterfalls/__golden__/waterfalls-128x72.json: 0.88% pixels differ`, `waterfalls hero 42° rainbow chromaDelta=58 encodeCpuMs=0.000`.
- Full `pnpm check`: verified on merged HEAD (see PR comment).
