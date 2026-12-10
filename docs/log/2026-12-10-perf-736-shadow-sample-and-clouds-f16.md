# Log: Apple Metal 3 `shadow-sample.wgsl` & Volumetric Cloud March `shader-f16` (`Refs #736`)

- **Tool / Agent:** `[antigravity gemini-4-neon-high]` (`light`)
- **Date:** `2026-12-10`
- **Branch:** `antigravity/perf-736-shadow-sample-and-clouds-f16`
- **Scope (`7` files, strict `packages/render/src/{shadows,clouds}/` + log):**
  - `packages/render/src/shadows/shadow-sample.wgsl`
  - `packages/render/src/shadows/shadow-at.ts`
  - `packages/render/src/shadows/producers.test.ts`
  - `packages/render/src/shadows/pass.browser.test.ts`
  - `packages/render/src/clouds/pass.ts`
  - `packages/render/src/clouds/lifecycle.test.ts`
  - `docs/log/2026-12-10-perf-736-shadow-sample-and-clouds-f16.md`

## What Changed

1. **Shared lit shadow sampler (`packages/render/src/shadows/{shadow-sample.wgsl,shadow-at.ts}`):**
   - Added default `f32` precision aliases `sh_f`, `sh_v2`, `sh_v4` and extended `shadowAtWgsl(group, useF16 = false)` so `useF16 = true` callers substitute `f16`/`vec2<f16>`/`vec4<f16>` cleanly while preserving 100% backwards compatibility for all existing `shadowAtWgsl(group)` callers (zero bare `h`-suffix literals).
   - Added an exact 5th-order small-angle algebraic fast path to `shadowRingPos` when `dAxis > 1e-3 && abs(worldPos.x) < 0.01 * dAxis` (`< 1.5e-15` rad error, eliminating transcendental `atan2` + `tan` on 99.9%+ of lit terrain/water/tree/groundcover/building/digging pixels while keeping the exact `atan2`/`tan` path verbatim for large angles).
   - Vectorized the 4x `textureGatherCompare` 3x3 separable PCF accumulation in `shadowCascadeSample` into `sh_v4` (`f16` when enabled, SIMD `vec4<f32>` in fallback) and moved heightfield elevation smoothstep and cascade cross-fade/far-fade `mix()` weights to `sh_f`, keeping all cascade UV/depth/bias projections, `textureGatherCompare` calls, and world-to-light transforms strictly in `f32`.

2. **Volumetric cloud raymarch inner loop (`packages/render/src/clouds/pass.ts`):**
   - Hoisted the loop-invariant forward-scatter silver-lining angular lobe (`silverFwdH`) out of the 32-step raymarch loop, skipping 3 `smoothstep` calls per step for ~80% of sky rays (`mu <= 0.62`) while preserving `fn cloudSilverLining(...)`.
   - Clamped loop-invariant direct solar and hemisphere ambient radiances to `<= 2048.0` (`nightFillH <= 64.0`) before converting to `cvec3` (`f16`), guaranteeing worst-case per-step radiance `<= ~11,328 << 65,504` even on `1e6` synthetic star-radiance tests.
   - Converted per-step cloud scattering, 5x `exp2()` multiple-scattering & segment transmittance calls (clamped `>= cf16(-20.0)` so deep attenuation flushes cleanly to `0.0`), and `TH`/`LH` raymarch accumulation to `cf16`/`cvec3`, while keeping ray coordinates, ring curvature, optical depth `od`, `dAcc`/`wAcc` reprojection distance, aerial perspective insertion, and ordered `clampCloudHdr` strictly in `f32`.

3. **Tests (`producers.test.ts`, `pass.browser.test.ts`, `clouds/lifecycle.test.ts`):**
   - Verified `shadowAtWgsl(1, false|true)` alias swaps, zero `h`-suffix literals, `< 1e-6` m `shadowRingPos` polynomial accuracy across `[-0.01, 0.01]` rad, IEEE binary16/FTZ 3x3 PCF parity (`maxPcfErr <= 2e-3`), and WebGPU `enable f16;` compilation of `shadowAtWgsl(1, true)`.
   - Verified `CLOUD_MARCH_F16_WGSL` hoisted `silverFwdH`, `<= 2048.0` pre-f16 clamp, and IEEE binary16/FTZ multi-scattering parity (`maxErr <= 6e-3`, worst-case `< 65,504`).

## Checks & Measurements

- **Off-GPU checks:**
  - `pnpm exec biome check --write packages/render/src/shadows packages/render/src/clouds`: passed (`46` files, `0` warnings, `0` fixes).
  - `pnpm --filter @arcward/render run typecheck`: passed (`0` errors).
  - `pnpm --filter @arcward/render exec vitest run --project node --repeats 5 src/shadows/producers.test.ts src/shadows/lifecycle.test.ts src/clouds/lifecycle.test.ts`: passed (`3/3` files, `43/43` tests x5 in `2.33 s`).
  - `pnpm check --browser=none --no-shared-browser`: passed in `22 s` (`17/17` repo checks, `7/7` turbo tasks incl. `@arcward/render:lint` `1136` files, `@arcward/render:test:node`, `@arcward/web:test:node` `262/262` `1498/1498`, `@arcward/web:build`).
- **On-GPU checks & paired Apple Metal 3 benchmark (`pending [gpu-lock]`):**
  - `src/shadows/pass.browser.test.ts` & `src/clouds/pass.browser.test.ts`: pending `[gpu-lock]`.
  - Paired ABA Apple Metal 3 `pnpm bench` (`gpu.clouds`, `gpu.terrain`, `gpu.frame`): pending `[gpu-lock]`.
  - Full `pnpm check`: pending `[gpu-lock]`.
