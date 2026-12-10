# 2026-12-09 Phase-4 Metal 3 X-Ray (`canyon-swifts`, `meadow-butterflies`, `summit-alpenglow`, `rim-meteors`)

**Tool / Model:** `[antigravity gemini-flash-next]` (`render-terrain`)  
**Branch:** `antigravity/perf-736-render-swifts-butterflies-alpenglow-meteors-metal3`  
**Refs:** `#736`, `#2280`

## Summary

Profiled all 4 passes with hardware `timestamp-query` interleaved ABBA (`[A,B,B,A]` / `[B,A,A,B]`, 26 frames, first 6 discarded, `batch = 16–48`, GPU compute clock-lock pre-pass) and `rgba16float` pixel-diff parity (`>= 99.99% <= 1e-3`, `0` occlusion bleeds, `0` NaNs) on real Apple Metal 3 (`vendor: 'apple'`, `architecture: 'metal-3'`, `hasF16: true`, `errors: []`).

- **Kept (`>= 5%` Metal 3 win + `pass.ts` hygiene):** **`SummitAlpenglowPass`** (`packages/render/src/summit-alpenglow/`).
  - **`1440p` Open (`48` summits):** **`0.63785 -> 0.58160 ms`** (`-5.75%` IQM, **`-8.82%` p50**, **`-24.26%` p10**, `-5.40%` paired median; **`99.99764% <= 1e-3`**, `maxAbs = 0.001953`, `0` NaNs).
  - **`1440p` Occluded (`depth = 0.25`, `48` summits):** **`0.53047 -> 0.48264 ms`** (`-6.02%` IQM, **`-9.02%` p50**, **`-24.30%` p10**, `-5.44%` paired median; **`99.998074% <= 1e-3`**, `0` bleeds, `0` NaNs).
  - **`1080p` Open (`48` summits):** **`0.36364 -> 0.33273 ms`** (`-5.20%` IQM, **`-8.50%` p50**, **`-24.49%` p10**, `-5.39%` paired median; **`99.998505% <= 1e-3`**, `0` NaNs).
  - **Pure-`f32` fallback (`buildSummitAlpenglowShaderWgsl(false)` / `SUMMIT_ALPENGLOW_SHADER_WGSL`):** **`99.999946%`–`99.999952% <= 1e-3`** (`maxAbs = 0.001465`, `0` bleeds, `0` NaNs) with `-7.70%` to `-8.31%` p50 / `-3.97%` to `-4.96%` IQM speedup.
- **Left Untouched (`0` file churn — empirically verified `< 5%` Pareto on Apple Metal 3):**
  - **`CanyonSwiftsPass`** (`144` instances, `0.013 ms` clock-locked / `0.038 ms` unlocked): `triv_fs` ceiling `-5.76%` IQM / `-6.3%` paired (`+3.07%` IQM at `1080p`); clock-locked `hoist_f16` `-3.09%` IQM / `-2.91%` paired Open, `-1.63%` IQM / `-2.89%` paired Occ.
  - **`MeadowButterfliesPass`** (`144` instances, `0.015 ms` clock-locked / `0.034 ms` unlocked): `triv_fs` ceiling `-2.60%` paired (`1440p` Open) / `-1.30%` IQM (`1080p` Open); clock-locked `hoist_f16` `-3.06%` IQM / `+1.58%` paired Open, `-4.35%` IQM / `+2.04%` paired Occ.
  - **`RimMeteorsPass`** (`6` active streaks, `0.006–0.034 ms`): `triv_fs` ceiling `-0.13%` IQM / `-0.09%` p50 / `-0.09%` paired; `nodisc` `-0.6%` IQM; `nodisc_exp2_f16` `-1.83%` IQM / `+0.05%` paired (`1440p` Open), `-0.03%` IQM (`1440p` Occ), `+0.28%` IQM (`1080p`).

## Changes Applied (`SummitAlpenglowPass`)

1. **`packages/render/src/summit-alpenglow/summit-alpenglow.wgsl`:**
   - Compacted `VOut` from two interpolated `savec4` attributes (`16 B`) to a single smooth `vec2<saf16>` (`uvCoord`) plus a `@interpolate(flat) summitMeta: savec4` (`glowScale * 0.58`, `crimsonMix`, `phase01`, `sunSideBias`) (`12 B`, eliminating unnecessary vertex-to-fragment interpolation of per-summit constants).
   - Added early vertex-stage offscreen reject when `glowScale <= 0.002`.
   - Removed all 3 `discard;` branches (`return vec4<f32>(select(vec3<f32>(0.0), clamped, keep), 0.0);`), preserving additive `(one, one)` / `(zero, one)` blending cleanly.
   - Folded symmetric quad-edge fade into `smoothstep(0.0, 0.24, min(u, 1.0 - u)) * smoothstep(0.0, 0.22, min(v, 1.0 - v))` (2 `smoothstep` calls instead of 4) and removed the redundant `clamp` on `flankWarmth` (bounded in `[0.05, 0.95]` by construction).
   - Replaced two `sin()` transcendental calls in `fs` with cycle-wrapped triangle-folded quintic minimax polynomial (`sTri`, `sTri2`, `sPoly`) evaluated in `saf16`, centered directly into `0.86 + f32(saf16(0.084) * sPoly.x + saf16(0.056) * sPoly.y)` to avoid `0.72` `f16` ULP rounding bias across overlapping additive layers.
2. **`packages/render/src/summit-alpenglow/pass.ts`:**
   - Added sync `createRenderPipeline` fallback alongside `createRenderPipelineAsync` in `init()`.
   - Guarded `!ctx?.view || !ctx.frameUniforms` and standalone `!canCoalesce && (!ctx.colorView || !ctx.depthView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')` BEFORE any `writeBuffer` upload in `encode()`.
   - Cleared `#color.view` and `#depth.view` in `destroy()`.
3. **`packages/render/src/summit-alpenglow/pass.test.ts`:**
   - Updated the WGSL structural invariant check for folded symmetric `min(u, 1.0 - u)` / `min(v, 1.0 - v)`, `@interpolate(flat) summitMeta: savec4`, and zero `discard;`.
   - Added unit coverage for pre-`writeBuffer` standalone target/encoder/frameUniforms skip guards, sync `createRenderPipeline` fallback, and `hasReadOnlyDepth: true` coalescing.

## Verification Results

- **`biome check --vcs-enabled=false packages/render/src/summit-alpenglow/pass.ts packages/render/src/summit-alpenglow/pass.test.ts`:** `0` issues (`Checked 2 files in 34ms`).
- **`tsc -p packages/render/tsconfig.json --noEmit`:** exit `0`.
- **`vitest run --project node src/summit-alpenglow src/canyon-swifts src/meadow-butterflies src/rim-meteors`:** **`4/4` files, `26/26` PASS** (`summit-alpenglow` `9/9`, warm CPU pack `0.0135 ms/frame`).
- **Single-file `chromium-isolated --no-file-parallelism` WebGPU browser tests (Apple Metal 3, `f16=true`):**
  - `src/summit-alpenglow/pass.browser.test.ts`: **`3/3` PASS** (`normalised=0.135 ms`, `summits=48`, `cacheHit=true`, `probes=0`)
  - `src/canyon-swifts/pass.browser.test.ts`: **`3/3` PASS** (`p50=0.1040 ms`)
  - `src/meadow-butterflies/pass.browser.test.ts`: **`3/3` PASS** (`p50=0.1038 ms`)
  - `src/rim-meteors/pass.browser.test.ts`: **`3/3` PASS** (`p50=0.0992 ms`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: **`1/1` PASS**
- **`node --experimental-strip-types tools/check/src/cli.ts`:** **`17/17` passed** (exit `0`).
- **`@arcward/web` Vite build:** **`1,992` modules, `✓ built in 2.44s`** (exit `0`).
