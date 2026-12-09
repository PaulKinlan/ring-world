# Phase 4 Metal 3 Optimization & Saturation Audit: `WaterfallsPass` & `DiggingPass`

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`gemini-flash-next`, `render-taa` swarm worker)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-digging-and-waterfalls-phase4-metal3` (based on `origin/main` `9db92122`)
- **Hardware:** Apple Silicon Metal 3 (`shader-f16: true`, `timestamp-query: true`), Chromium WebGPU headless with `disable_timestamp_query_quantization`

## What Was Done

### 1. `WaterfallsPass` (`packages/render/src/waterfalls/*`) — Verified `>= 5%` Real Metal 3 Speedup Shipped
X-ray profiling (`R1–R5`) showed that on `twin-falls` (`bilN=12`), `92.6%` of `WaterfallsPass` GPU time (`1.685 / 1.820 ms` at `2560x1440`) executes in `fsBillboard`, with `51.4%` in `fbm2W`/`vnoise2W` and `17.3%` in per-pixel lighting (`hgPhaseW`, `evalMistRainbow`, `evalWarmMistRim`). Further experiments established:
- Converting `lit`/`atmos`/`alpha` (`R2/R3`) or `1.2704 - 1.04 * sunCos` (`R6`) to `f16` degrades multi-layer blend parity below `99.99%` (`96.79%–98.31%` and `0%` respectively due to cancellation/quantization).
- Algebraic `f32` SIMD `hash24W` (`R5`) fails parity (`99.21%`, `maxAbs = 0.4355`) across `fract` discontinuities and does not improve speed (`-0.8%`).

Implemented clean `100%`-parity algebraic + specialization optimizations strictly inside `packages/render/src/waterfalls/`:
- **`packages/render/src/waterfalls/waterfalls.wgsl`:**
  - Added `override WF_WARM_RIM: bool = true;` and `override WF_RAINBOW: bool = true;` specialization constants gating both `vsBillboard`/`fsBillboard` and `fsVolume`.
  - Packed hoisted `warmQuadScale` (`0.72 * 0.24 * starGain * smoothstep(0.05, 0.45, sunVis) * clamp(sunInfo.y, 0, 1)`) and `rainbowDayGain` (`0.42 * starGain * smoothstep(0.15, 0.45, sunVis) * smoothstep(0.02, 0.22, sunDir.z)`) into the `.w` lanes of existing flat varyings `BillboardVOut.metaMaxDepthSun` (`vec4<f32>`) and `BillboardVOut.sunDir` (`vec4<f32>`) with zero additional `@location` registers, folding the `0.28` ambient warm-rim term once per vertex into `baseLitColor`.
  - Inlined dual-lobe Henyey-Greenstein phase and single `dot(rd, sunDir)` evaluation in `fsBillboard` (`0.034835834` and `0.030557749` with two `inverseSqrt` calls), eliminating 3 redundant `dot()` calls, `evalMistRainbow`/`evalWarmMistRim` gate recomputation, and `wf.starAndGain.xyz` multiplies.
  - Replaced `pow(max(backDot, 1e-6), 2.5)` in `fsRibbon` with `backDot * backDot * sqrt(backDot)` under the `backDot > 1e-6` guard.
- **`packages/render/src/waterfalls/pass.ts`:**
  - Added exported frustum test `isMistRainbowVisibleInView(sunDirX, sunDirY, sunDirZ, sunVis, yaw, pitch, fovRad, aspect)` using exact interior + 1D rectangle-edge extrema with a conservative `0.02` cosine safety margin.
  - Expanded lazy `#specPipes` / `#specPending` cache from `4` to `16` entries keyed by `(hasAtmos, sunLit, warmRim, rainbow)` (`15` initialized to `baseTriplet`, keeping `ribbon` constants untouched).
  - Updated both coalesced `sharedColorPass` and standalone `beginRenderPass` fallback paths to share `applySharedColorViewport(...)` inside `try/finally` (`0` per-frame heap allocations).
- **`packages/render/src/waterfalls/pass.test.ts`:**
  - Updated `backDot` guard assertion, added unit tests for `isMistRainbowVisibleInView` (sun/horizon gates, malformed inputs, sunward/narrow-hole rejection, negative `aF` edge intersections), `WF_WARM_RIM`/`WF_RAINBOW` specialization, VS `.w` WGSL packing (`f16` + `f32`), and standalone viewport application.

### 2. `DiggingPass` (`packages/render/src/digging/*`) — Pareto Saturation Findings (`0` Edits)
Clock-locked Metal 3 X-ray and ABBA (`R1–R6`) confirmed `origin/main` (`M1.5` depth prepass + `equal` color pass, `f16` triplanar/lighting, front-to-back sort, 4-corner `digHash24`) is already Pareto-saturated:
- Tightening `VOut` to `f16` (`R2`, `99.93%` parity) and tangent rotation to `f16` (`R4`, `99.76%` parity) both regressed `p50` (`+5.9%` / `+7.2%`).
- Clean 3-mode ABBA on `f16` `digFoundationDetail` (`R5`) measured `-0.20%` (`0.5490 -> 0.5479 ms`); `fsPrepass` `digNoise2Val` `f16` (`R6`) measured `-1.38%` paired at `1440p` (`0.089 ms` pass) with `rgba8` 1-bit diffs (`99.92%`); mixed-distance/material quarry per-chunk `(tier, hasFoundation)` bucketing (`31` chunks, `R6`) measured `-1.62%` paired at `1440p` (`0.1499 -> 0.1470 ms`) and `-3.14%` paired at `1080p` (`0.1012 -> 0.0996 ms`).
- Kept `packages/render/src/digging/*` untouched (`0` sub-5% churn).

## Measurements (`verify-waterfalls-final.mjs`, Apple Metal 3, 10 interleaved ABBA quads per scene, `errs: []`)

| Case | Mode | `p10` Baseline -> Head | `p10` Delta | `p50` Delta | Paired Median | Pixel Parity (`<= 1e-3`) | NaNs |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `day1440` (`twin-falls`, `2560x1440`, `bilN=12`, `WF_RAINBOW=0`) | `shader-f16` | `1.8370 -> 1.6675 ms` | **-9.23%** | **-13.75%** | **-12.92%** | **99.9999%** (`gt1e3=3/3.68M`, `gt1e2=0`, `maxAbs=0.001953`) | `0` |
| `day1440` (`twin-falls`, `2560x1440`, `bilN=12`, `WF_RAINBOW=0`) | `f32` fallback | `1.9074 -> 1.7330 ms` | **-9.14%** | **-10.42%** | **-9.14%** | **99.9998%** (`gt1e3=6/3.68M`, `gt1e2=0`, `maxAbs=0.001953`) | `0` |
| `day1080` (`twin-falls`, `1920x1080`, `bilN=12`, `WF_RAINBOW=0`) | `shader-f16` | `1.0424 -> 0.9521 ms` | **-8.67%** | **-12.67%** | **-8.64%** | **99.9998%** (`gt1e3=5/2.07M`, `gt1e2=0`, `maxAbs=0.001953`) | `0` |
| `day1080` (`twin-falls`, `1920x1080`, `bilN=12`, `WF_RAINBOW=0`) | `f32` fallback | `1.0887 -> 0.9885 ms` | **-9.20%** | **-10.84%** | **-8.84%** | **99.9998%** (`gt1e3=4/2.07M`, `gt1e2=0`, `maxAbs=0.001953`) | `0` |
| `anti1440` (`twin-falls`, `2560x1440`, `bilN=12`, `WF_RAINBOW=1`) | `shader-f16` | `0.8007 -> 0.7573 ms` | **-5.43%** | **-5.01%** | **-5.41%** | **100.0000%** (`gt1e3=0`, `maxAbs=0.000488`) | `0` |
| `anti1440` (`twin-falls`, `2560x1440`, `bilN=12`, `WF_RAINBOW=1`) | `f32` fallback | `0.8378 -> 0.7860 ms` | **-6.18%** | **-15.41%** | **-6.27%** | **100.0000%** (`gt1e3=0`, `maxAbs=0.000488`) | `0` |

## Verification & Pre-Existing Test Note
- `pnpm exec biome check packages/render/src/waterfalls/`: PASS (`0` errors).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/waterfalls/ src/digging/`: PASS (`10/10` files, `70/70` tests).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/wgsl/wgsl-compile.browser.test.ts`: PASS (`1/1` test).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism -t "respects terrain depth occlusion" src/waterfalls/pass.browser.test.ts`: PASS (`1/1` test, `maxPixelDiff = 0`, identical to clean `origin/main`).
- **Pre-existing `origin/main` test-order `1`-LSB failure (`pass.browser.test.ts:411`):** Running the full `src/waterfalls/pass.browser.test.ts` file without `-t` passes `5/6` tests (`golden waterfalls-128x72.json`: `0.88% pixels differ`, rainbow `chromaDelta=58`, `reducedMotion` `0`-byte freeze) and fails Test #4 (`occBg` vs `occWithFall` `expected 1 to be +0`) on **both** unmodified `origin/main` (`git stash`, `5/6`) and this branch (`5/6`), while `-t "respects terrain depth occlusion"` passes `1/1` on both. Left `pass.browser.test.ts` untouched and reported the finding to `@coordinator`.
- `node tools/check/src/cli.ts`: PASS (`16/16` checks).
- `pnpm --filter @arcward/web build`: PASS.
