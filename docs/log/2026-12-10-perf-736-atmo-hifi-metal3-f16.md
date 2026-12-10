# Metal 3 `shader-f16` Optimization: `atmosphere-hifi` (`hifi-sky.wgsl` & compute LUT/froxel/skylight) (`Refs #736`)

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-736-atmo-hifi-metal3-f16`
- **Refs:** `#736`

## Summary

Expanded Apple Metal 3 `shader-f16` (`ff16`/`fvec2`/`fvec3`/`fvec4` with clean `f32` fallback when `shader-f16` is absent) across `packages/render/src/atmosphere-hifi/` while preserving `f32` precision for ray-cylinder/rim-wall/end-cap intersections, planet-scale distances, angular radii (`effAlpha`/`starAlpha`), 72nd-power water sun glint, and optical-depth integration, and keeping `common.wgsl` standalone `f32` so `packages/render/src/reflections/probe.ts` compiles unchanged:

1. **Overflow-safe HDR narrowing helpers (`wgsl-precision.ts`):**
   - Added `HIFI_F16_MAX = 65504.0`, `hifiToF16Rgb`, `hifiToF16CappedRgb`, `hifiToF16HueRgb`, and `hifiToF16Trans` to `hifiPrecisionHeaderWgsl(useF16)` using Metal-3-fast-math-safe ordered comparisons (`>= 0.0`) so bright solar disc pixels (`38x` limb-darkened radiance) and extreme `1e6` star radiance never produce `f16` `Inf`/`NaN` or shift chromaticity.
2. **Full-screen `hifi-sky.wgsl` shading & compositing (`gpu.hifi-sky`):**
   - Converted `HskyStarEval`, `hskyStarLayer`, `hskyStarfieldVisible`, `hskyLimbDarkening`, `hskyArchOwnAir`, `hskyShadeEndCap`, `hskyShadeWall`, `hskyShadeInnerArch`, `hskyEvalStar`, `hskySampleNearAtmos`, and `hskyFsGeneral` shading/sky-arch/rim-wall/starfield/glare/near-atmos compositing to `ff16`/`fvec3`/`fvec4`, eliminating redundant `f16 <-> f32` roundtrips and factoring `starCol * (diffuseTerm * sunScale + skyBounce)` in `hskyShadeInnerArch`.
   - Replaced `1.0 / dot(in.ray, in.ray)` + `sqrt` in `fs()` with single-cycle `inverseSqrt(max(dot(in.ray, in.ray), 1e-24))`.
   - Preserved `f32` final summation + hue-preserving `42.0` HDR cap (`SKY_HDR_CAP`) and all `f32` analytic geometry / airmass paths.
3. **Order-20 compute LUT/froxel/skylight passes (`lut-shaders.ts`, `froxel.wgsl`, `skylight.wgsl`, `pass.ts`):**
   - Added conditional `buildHifi{Trans,Ms,SkyView,Froxel,SkyLight}ShaderWgsl(useF16)` builders (retaining exact `HIFI_*_SHADER_WGSL = build*(false)` `f32` defaults), parallel `Promise.all` compute pipeline compilation with generation-guarded `f16 -> f32` fallback, and `usingF16` / `lastUsedF16` telemetry on `AtmosphereHifiPass`.
   - Halved workgroup threadgroup memory in `buildMultiScatter` (`array<fvec3, 64>`) and `integrateSkyLight` (`array<fvec3, 128>`), with overflow-safe lane caps (`1000.0` x 64 <= `64000`, `500.0` x 128 <= `64000`) and hoisted `2 / n` skylight normalization to keep night-time lanes above `f16` subnormals.
   - Replaced 3 per-slice `exp()` calls inside `froxel.wgsl`'s 32-slice loop with native `exp2()` using hoisted `-log2(e)` scale factors and clamped `rgba16float` storage writes through `hifiToF16Rgb`/`hifiToF16Trans`.
4. **Tests (`guards.test.ts`, `pass.browser.test.ts`):**
   - Extended unit tests to cover all 5 compute shader `f16`/`f32` builders, `HIFI_F16_MAX = 65504.0` clamp guards, `0` literal `h` float suffixes, `AtmosphereHifiPass.usingF16`/`lastUsedF16`, and compute `f16 -> f32` fallback.
   - Extended real-WebGPU `pass.browser.test.ts` to assert `prepare.usingF16` / `prepare.lastUsedF16` match `device.features.has('shader-f16')`.

## Off-GPU Verification

- `./node_modules/.bin/biome check packages/render/src/atmosphere-hifi/`: `26` files, `0` issues.
- `pnpm --filter @arcward/render typecheck`: `0` errors.
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 src/atmosphere-hifi/`: `6/6` files, `35/35` tests x10 PASS (`7.00 s`).
- `pnpm --filter @arcward/render exec vitest run --project node src/reflections/`: `3/3` files, `33/33` tests PASS (`283 ms`).
- `node --experimental-strip-types tools/check/src/cli.ts`: `17/17` repo checks PASS (incl. `wgsl`).
- `#8544` IP / `/Users/` scan: `0` hits across diff and log.

## Paired Apple Metal 3 Measurements (`[gpu-lock]` pending)

- Pending paired `pnpm bench` (`macbook-great-bare-high`, `ref-high-day`, `1440p`) + full `pnpm check` on `[gpu-lock]` turn.
