# Log: Apple Metal 3 `shader-f16` Varyings & Fragment Shading for Digging & Building (`Refs #736`)

- **Tool / Agent:** `[antigravity gemini-4-neon-high]` (`light`)
- **Date:** `2026-12-10`
- **Branch:** `antigravity/perf-736-digging-and-building-f16`
- **Scope (`6` files, strict `packages/render/src/{digging,building}/` + log):**
  - `packages/render/src/building/pass.ts`
  - `packages/render/src/building/building.wgsl`
  - `packages/render/src/building/building.test.ts`
  - `packages/render/src/digging/digging.wgsl`
  - `packages/render/src/digging/pass.test.ts`
  - `docs/log/2026-12-10-perf-736-digging-and-building-f16.md`

## What Changed

1. **Building pass (`packages/render/src/building/{pass.ts,building.wgsl}`):**
   - Extended `BLDG_F32_ALIASES` / `BLDG_F16_ALIASES` with `b_v2` and `b_v4` (`vec2<f16>`/`vec4<f16>` when `shader-f16` is enabled, `f32` fallback when absent).
   - Packed bounded inter-stage `VOut` varyings `worldNormal: b_v3`, `albedo: b_v3`, and `matMeta: b_v4` (`roughness`, clamped `weathering`, `beaconGlow`, `sheltered`) into `f16` (saving `20` bytes/fragment of TBDR varying bandwidth), while keeping `clipPos`, `camRelPos`, and world-locked `localMeta` (`floor`/`fract` weathering coordinates) strictly in `f32`.
   - Converted fragment weathering patina/tint blends, clamped `ndotlH`/`ndoth` (`[0, 1]`), power-free `ndh2..ndh32` specular lobe (`ndoth > b_f(1e-3)` FTZ-safe guard), sunlit bevel rim highlight, hemisphere fill, hearth pulse scaling, and shelter warmth onto `b_f`/`b_v3` (`<= 125 << 65504` max radiance), while preserving `f32` for `shadowAt(camRel, N)`, `L+V` / `hvLen2 > 1e-8`, `sin(frame.time.x * ...)`, and ordered `clampBuildingHdr` (`<= 1e20`).

2. **Digging pass (`packages/render/src/digging/digging.wgsl`):**
   - Packed bounded inter-stage varyings in `VOut` (`worldNormalAndFound`, `localNormalAndCos`, `albedoRough`) and `PrepassVOut` (`worldNormalAndRough`, `localNormalAndFound`) into `vec4<hf>` (saving `24` bytes/fragment in color pass and `16` bytes/fragment in prepass), while keeping `@invariant @builtin(position) pos`, `camRelPos`, `triCoordAndSin`, `triCoord`, and `prevClip` strictly in `f32`.
   - Converted `digNoise2Val` cubic spline interpolation (keeping `floor`/`digHash24` in `f32`), `FoundationSample` + `digFoundationDetail` albedo/roughness/`f0`/bevel normal blends (keeping `fwidth`/`fract` anti-aliasing and `var brush = 0.5;` in `f32`), `digSurfaceRoughness` weights, and `localGradH` blending to `hf`/`vec3<hf>`.
   - Clamped `ndlH` and `ndhH` to `[0, 1]` in `hf` so binary16 dot-product rounding can never overshoot `1.0` in `specDenomH`, while keeping `1e-8` normal/tangent/sun normalization guards and ordered `clampDigHdr` (`<= 1e20`) in `f32`.

3. **Tests (`building.test.ts`, `pass.test.ts`):**
   - Added WGSL alias/varying/clamping assertions and IEEE binary16 + flush-to-zero (FTZ) numerical parity tests covering `building` `ndh32` specular + radiance ceiling (`maxDiff <= 4e-3`, `< 65504`) and `digging` clamped `specDenomH` under `1.0009765625` dot overshoot (`maxSpecDiff <= 4e-3`, `den16 >= 1`, `0` NaN/Inf).

## Checks & Measurements

- **Off-GPU checks:**
  - `pnpm exec biome check --write packages/render/src/building packages/render/src/digging`: passed (`22` files, `0` fixes).
  - `pnpm --filter @arcward/render run typecheck`: passed (`0` errors).
  - `pnpm --filter @arcward/render exec vitest run --project node --repeats 5 src/building/ src/digging/`: passed (`5/5` files x5).
  - `pnpm --filter @arcward/render run test:node`: `294/294` files passed (`2046/2046` tests in `4.27 s`).
  - `node tools/check/src/cli.ts`: `17/17` repo checks passed.
- **On-GPU checks & Apple Metal 3 hardware verification (`apple · metal-3`, `0` WebGPU/console errors):**
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/building/pass.browser.test.ts src/digging/pass.browser.test.ts`: `2/2` files, `9/9` tests passed in `3.34 s`:
    - `src/digging/pass.browser.test.ts` (`5/5`, `811 ms`): `f16=true`, `sw=false`, `frozenDiffBytes=0`, `excludedOptionB=1`, `64`-chunk warm CPU encode `0.080 ms` (`budget 0.5 ms`), HiFi `depthCompare: 'equal'` prepass agreement PASS.
    - `src/building/pass.browser.test.ts` (`4/4`, `2167 ms`): `f16=true`, `sw=false`, `frozenDiffBytes=0`, `optionBFiltered=true`, `prepassRan=true` depth safety PASS.
  - Paired Metal 3 hardware timestamp comparison (`src/building/pass.browser.test.ts`, `origin/main` vs branch, `n=16` frames):
    - `1920x1080` laptop (`512` parts): baseline p50=`0.1440 ms` / p95=`0.1495 ms` -> branch p50=`0.1443 ms` / p95=`0.1488 ms` (`-0.5%` p95).
    - `2560x1440` hero (`1024` parts): baseline p50=`0.3177 ms` / p95=`0.3221 ms` -> branch p50=`0.3173 ms` / p95=`0.3204 ms` (`-0.5%` p95).
  - Full `pnpm check`: verified on the exact final commit after recording these results (see PR `#4685` check comment).
