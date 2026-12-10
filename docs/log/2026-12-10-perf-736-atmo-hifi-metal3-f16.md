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
   - Added conditional `buildHifi{Trans,Ms,SkyView,Froxel,SkyLight}ShaderWgsl(useF16)` builders (retaining exact `HIFI_*_SHADER_WGSL = build*(false)` `f32` defaults), sequential `#initToken`-fenced compute pipeline compilation with `f16 -> f32` fallback, and `usingF16` / `lastUsedF16` telemetry on `AtmosphereHifiPass`.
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

## Paired Apple Metal 3 Measurements (`origin/main@b669361ee` vs this branch)

Measured in headless Chrome `159.0.8154.6` (`apple · metal-3`, `0` WebGPU/console errors across all runs):

- **Targeted real-WebGPU parity (`--project chromium-isolated`):**
  - `src/atmosphere-hifi/pass.browser.test.ts` + `src/reflections/pass.browser.test.ts`: **`2/2` files, `13/13` tests PASS (`4.18 s`)**
  - `prepare.usingF16 === true`, `prepare.lastUsedF16 === true`, `apply.usingF16 === true`, `hifiSky.usingF16 === true`; `golden src/atmosphere-hifi/__golden__/atmo-hifi-seam-128x72.json`: **`0.02%` pixels differ** (exact match with baseline); `1e6` star radiance and poisoned `NaN`/`+Inf` star/tint finite with `0` validation errors.
- **Paired ABA `pnpm bench` (`--headless --duration 3`, `after1 -> before [origin/main b669361ee] -> after2`):**
  - **`macbook-great-bare-high` (`2880x1800 -> 2429x1518` Retina, `0` errors):**
    - `gpu.hifi-sky`: p50 `0.0270 -> 0.0275 ms` (`A1=0.0280`, `A2=0.0270`), p95 `0.0520 -> 0.0520 ms`, p99 `2.6550 -> 1.4680 ms` (**`-44.7%`**), DVFS-norm `hifi-sky/resolve` **`0.0333 -> 0.0237` (`-28.9%`)** (unmodified `gpu.resolve` scaled `+44.9%` `0.810 -> 1.174 ms` under thermal DVFS).
    - `gpu.atmosphere-hifi`: p50 `0.0360 -> 0.0585 ms` (`A1=0.0550`, `A2=0.0620`, well under `0.40 ms` budget), p95 `0.0830 -> 0.0820 ms` (`-1.2%`), p99 `0.3290 -> 0.1670 ms` (**`-49.2%`**).
    - `gpu.atmo-hifi-apply`: p50 `0.0280 -> 0.0275 ms` (`-1.8%`), p95 `0.0530 -> 0.0520 ms` (`-1.9%`), p99 `0.4480 -> 0.1700 ms` (**`-62.1%`**), DVFS-norm `apply/resolve` **`-31.4%`**.
    - `gpu.frame`: B `5.941 / 9.525 ms`, Aavg `7.351 / 9.919 ms` (`A1=6.216`, `A2=8.486`, reflecting thermal DVFS across the 3 runs).
  - **`ref-high-day` (`1280x720`, `0` errors):**
    - `gpu.atmosphere-hifi`: p50 `0.0410 -> 0.0280 ms` (**`-31.7%`**, `A1=0.0280`, `A2=0.0280`), p95 `0.0840 -> 0.0530 ms` (**`-36.9%`**), p99 `0.4460 -> 0.2515 ms` (**`-43.6%`**).
    - `gpu.hifi-sky`: p50 `0.0270 -> 0.0135 ms` (`A1=0.0000`, `A2=0.0270`), p95 `0.0520 -> 0.0260 ms`, p99 `0.6100 -> 0.2785 ms` (**`-54.3%`**), DVFS-norm `hifi-sky/resolve` **`-12.1%`**.
    - `gpu.frame`: p50 `8.079 -> 6.709 ms` (**`-17.0%`**, `A1=6.224`, `A2=7.194`), p95 `9.504 -> 8.125 ms` (**`-14.5%`**).

## Final Verification

- Merged latest `origin/main` (`b669361ee`) cleanly and ran `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on the final pushed HEAD.
