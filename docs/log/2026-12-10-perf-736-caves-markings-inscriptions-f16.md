# Metal 3 `shader-f16` Optimization: `caves-lighting`, `world-markings` & `inscriptions` (`Refs #736`)

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-736-caves-markings-inscriptions-f16`
- **Refs:** `#736`

## Summary

Expanded Apple Metal 3 `shader-f16` coverage (with clean `f32` fallback, `0` literal `h`-suffixes, and ordered `>= 0.0` Metal-3 fast-math finite guards) across three screen-space / OBB decal fragment passes while keeping world/camera/depth/clip geometry, integer atlas indexing, and final HDR hue-preserving clamps in `f32`:

1. **`packages/render/src/caves-lighting/` (`pass.ts`, `caves-lighting.wgsl`, `caves-lighting.test.ts`):**
   - Extended `CL_F32_ALIASES` / `CL_F16_ALIASES` with `clv4` (`vec4<f32>` / `vec4<f16>`) and added Metal-3 fast-math-safe `caveSafeF16Vec4` (`[0, 1024]`).
   - Converted 4-wide SOA shaft beam/spot/starwell attenuation weights (`radialBeam`, `shaftAtten`, `radialCore`, `nadir`, `axialColumn`, `spot`, `ndotl`, `spotCore`, `nadirGlow`, `mF`) and 4-wide SOA point-light shading (`atten`, `ndl`, `ndotl`, `ptFocusH`, `wideSpill`, `tightBeam`, `cone`, `w`, `ptRgb`) to `clv4`/`clf` with overflow-proof caps (`bw`/`sw`/`sW`/`swW <= 60.0` so `1024 * 60 = 61440 < 65504`; `4 * 1024 * 1.55 = 6348.8 << 65504`).
   - Converted mouth indirect bounce and cavern sky-veil scalars (`enclosure`, `skyVeil`, `distFade`, `upBounce`, `nearFade`, `sealBounceAtten`, `bounceScale`, `encDeep`, `farVeil`, `baseDarken`, `veilAlpha`) to `clf` while keeping depth unprojection, surface normal reconstruction, and spatial distances strictly `f32`.
2. **`packages/render/src/world-markings/` (`pass.ts`, `decal.wgsl`, `pass.test.ts`):**
   - Extended `WM_F32_TYPES_WGSL` / `WM_F16_TYPES_WGSL` with `wmvec2` / `wmvec4` (`f16` / `f32` fallback).
   - Kept `rockNoise2` coordinate `floor`/`fract` hash in `f32` and moved Hermite fractional weights & bilinear `mix` onto `wmvec2`/`wmvec4`/`wmf16`.
   - Converted bounded `[0, 1]` decal mask, weathering, erosion, angle/depth/distance fades, crevice modulation, alpha, `sheltered`, `sunVis`, and `ndotl` scalars in `fs` onto `wmf16` while preserving `posCam`, OBB projection (`lx`/`ly`/`lz`), `reconstructDepthNormal`, `shadowAt`, `ambientAt`, and the `3.0` HDR clamp in `f32`.
3. **`packages/render/src/inscriptions/` (`inscriptions.wgsl`, `inscriptions.test.ts`):**
   - Vectorized ordered finite bounds in `insSafeF16Vec3` and `clampInscriptionsHdr`.
   - Converted glyph SDF groove/bevel/weathering/distance fade & alpha blending (`distFade`, `sdf16`, `g16`, `b16`, `weatherH`, `weatherCut`, `alpha`, `core16`) directly into `insf16`, removing redundant `f32 -> f16` conversions while preserving `f32` `sdf` for exact bevel finite differences (`sdf - sdfR`, `sdfB - sdf`) and `f32`/`u32` OBB projection & 6x4 atlas slot math.

## Off-GPU Verification

- `./node_modules/.bin/biome check packages/render/src/caves-lighting/ packages/render/src/world-markings/ packages/render/src/inscriptions/`: `27` files, `0` issues.
- `pnpm --filter @arcward/render typecheck`: `0` errors.
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 src/caves-lighting/ src/world-markings/ src/inscriptions/`: `7/7` files, `56/56` tests x10 PASS (`7.33 s`).
- `node --experimental-strip-types tools/check/src/cli.ts`: `17/17` repo checks PASS (incl. `wgsl`).
- `#8544` IP / `/Users/` scan: `0` hits across diff and log.

## Real Apple Metal 3 Verification (`apple · metal-3`, `shader-f16`)

- Targeted real-WebGPU suites (`pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/caves-lighting/pass.browser.test.ts src/world-markings/pass.browser.test.ts src/inscriptions/pass.browser.test.ts`): **`3/3` files, `7/7` tests PASS (`4.28 s`, `0` WebGPU validation errors):**
  - `caves-lighting`: `f16=true, software=false`, `warm frame encode best=0.070 ms` (budget `<= 0.20 ms` laptop / `<= 0.35 ms` hero).
  - `world-markings` (`64` visible decals, `adapter=hardware f16=true ts=true`): `1280x720(hifi)` **`p50=0.121 ms p95=0.126 ms`**, `1920x1080(hifi)` **`p50=0.188 ms p95=0.199 ms`**, `1280x720(m1)` **`p50=0.142 ms p95=0.147 ms`**, `1920x1080(m1)` **`p50=0.222 ms p95=0.230 ms`**.
  - `inscriptions` (`64` glyph OBBs, `f16=true`): laptop `1920x1080` **`p50=0.1268 ms p95=0.1303 ms`**, hero `2560x1440` **`p50=0.1952 ms p95=0.2818 ms`**.
- Merged latest `origin/main` (`8f401686a`) cleanly and verified full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on final pushed HEAD.
