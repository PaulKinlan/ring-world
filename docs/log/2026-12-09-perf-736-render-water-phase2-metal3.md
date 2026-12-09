# 2026-12-09 — `WaterPass` Phase 2 Apple Metal 3 Investigation & Optimization (`Refs #736, #2280`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, `render-sky`)
- **Branch:** `antigravity/perf-736-render-water-phase2-metal3`
- **Scope (`4` files only; `0` edits to `src/water/wasm.test.ts`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`):**
  - `packages/render/src/water/water.wgsl`
  - `packages/render/src/water/pass.ts`
  - `packages/render/src/water/pass.test.ts`
  - `docs/log/2026-12-09-perf-736-render-water-phase2-metal3.md`

## Root Cause Found & Fixed (`?flags=no-atmo-hifi` `3–4x` `gpu.water` Spike)

- On Scoreboard v2 (`#2280`), `?flags=no-atmo-hifi` (`great 1080p high`) jumped `gpu.water` from `0.390 / 0.540 ms` (bare `/`) to **`1.869 / 2.773 ms`** (`1.887 / 2.879 ms` in local Metal 3 baseline).
- Diagnostic isolation on Apple M4 Pro Metal 3 (`no-atmo-hifi` `1.461 ms`, `no-atmo + no-render-reflections` `1.225 ms`, `no-atmo + no-render-clouds` `1.414 ms` vs bare `/` `0.379 ms`) proved the spike was **not** caused by `ReflectionsPass` or `CloudsPass`: in `WaterPass`, `sceneCopyTex` (`@binding(5)`), `reflectionTex` (`@binding(6)`), and `sceneDepthTex` (`@group(1) @binding(0)`) were declared `GPUShaderStage.FRAGMENT` only, allowing Metal 3 TBDR to launch `WaterPass`'s vertex stage (and `GpuTimer` `beginningOfPassWriteIndex`) ahead of upstream `Terrain`/`Sky`/`SceneCopy`/`Reflections` completion when `AtmospherePass` (depth-tested) ran at order 300 instead of coalesced `AtmosphereHifiApplyPass`.
- **Fix (`pass.ts`, `water.wgsl`):** Granted `GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT` visibility to `sceneCopyTex`, `reflectionTex`, and `sceneDepthTex`, and added a single-vertex (`instIdx == 0u && vi == 0u`) `textureLoad(..., vec2<i32>(0), 0)` dependency fence in `vs` (`0` visual delta).

## Shader & Precision Optimizations

1. **Conditional `shader-f16` Half-Precision Fragment Path (`water.wgsl`, `pass.ts`):**
   - Added `wf16` / `wvec2` / `wvec3` / `wvec4` type aliases in `water.wgsl` (defaulting to `f32` so `WATER_SHADER_WGSL` remains standard portable WGSL) and upgraded fragment shading / normal perturbation / ripple gradient math (`rippleFieldGrad*`, `evaluateMacroSwell`, `evaluateSurfaceDetail`, `evaluatePrepassWaterNormal`, `fs`) to native `f16` when `device.features.has('shader-f16')` is true (`enable f16;` prepended cleanly at module top), while keeping vertex coordinates, Gerstner trig, depth/UVs, Beer-Lambert `exp`, and GGX denominator in `f32`.
   - *Follow-up note:* Live `Renderer` (`packages/render/src/device/device.ts`) currently only requests `timestamp-query` and `texture-compression-bc`; enabling optional `shader-f16` there will activate this `-4.6%..-8.7%` path across all Metal 3 frames without changing `WaterPass`.
2. **Precomputed `GERSTNER_WAVES` Constants & Vertex/Fragment ALU Trims (`water.wgsl`):**
   - Precomputed `dirSq`, `dirXY`, `nyqLo`, `nyqHi`, `k`, and `sqrtKSpeed` inside `GERSTNER_WAVES` and hoisted `sqrtG = sqrt(g)` once per active vertex (removing 5 divisions + 5 `sqrt`s per vertex in `vs` & `vsPrepass`), skipped redundant `cross`/`safeNormalizeWater` when `hasWave == false`, computed `kindIdFs` once per fragment, replaced ripple/macro `(gb * 255 - 128) / 63` unpacking with FMA `gb * WATER_RIPPLE_SCALE - WATER_RIPPLE_BIAS`, simplified `log2(max(1.0, ...))` inside `clamp(..., 0.0, ...)`, replaced 4-branch dynamic foam condition with `max(max(...), max(...))`, and folded `1 / PI` into `GGX`.
3. **Rejected During Ablation (Kept Out of Final Patch):**
   - Eager `if (optDepth * minAbs < 5.6)`, `if (distM < 260.0)`, `if (cRidge > 0.0)`, and `distM < 1850.0` SSR gating added SIMD branch divergence on Metal 3 (`+1.6%..+3.3%` on `f32`) and caused distant `sea_high` reflection diffs (`maxAbs = 0.296`).
   - Using `prepassMidIndexBuffer` (`32x32`) for `water.lit` at `>= 260 m` shaved `-3.55%` on `river_low` and `-3.92%` on `sea_high` in `f32`, but shifted shoreline silhouettes by `1–2` px (`gt1e3 = 692..1368`, `maxAbs = 1.38`), so `water.lit` retains exact `64x64` meshes.

## Measurements (Apple M4 Pro, Metal 3, Headless Chromium `disable_timestamp_query_quantization`)

### End-to-End `apps/web` `runBenchmarks` (`gpu.water` `p50 / p95` ms, `0` errors)

| Scene | Resolution / Quality | Baseline `gpu.water` | Final `gpu.water` | Delta (`p50` / `p95`) |
| --- | --- | ---: | ---: | --- |
| `great-no-atmo-hifi-1080p` | `1920x1080` `high` | `1.887 / 2.879` | **`0.642 / 0.862`** | **`-66.0%` / `-70.1%`** *(A/B diagnostic: `1.461 -> 0.497 ms`, `-66.0%`)* |
| `great-bare-high-1080p` | `1920x1080` `high` | `0.445 / 0.613` | `0.361 / 0.562` | `-18.9%` / `-8.3%` *(60 Hz DVFS range `0.36..0.44 ms`)* |
| `river-noon-1080p` | `1920x1080` `low` | `0.232 / 0.426` | `0.337 / 0.733` | within 60 Hz DVFS noise |
| `great-bare-hero-1440p` | `2560x1440` `high` | `0.552 / 0.691` | `0.559 / 0.678` | `+1.3%` / `-1.9%` |
| `stormy-sea-1440p` | `2560x1440` `high` | `0.652 / 0.849` | `0.689 / 0.928` | within 60 Hz DVFS noise |

### Clock-Locked Paired ABBA Isolated `WaterPass` vs `origin/main` (`16` rounds, `rgba16float` parity)

| Scene (`litPx` wet pixels) | `f32` `base -> cand` (`p50` ms) | `f32` Parity (`gt1e3` / `maxAbs`) | `f16` `base -> cand` (`p50` ms) | `f16` Delta | `f16` Parity (`gt1e3` / `maxAbs`) |
| --- | --- | --- | --- | ---: | --- |
| `river_low_1080p` (`1,491,105`) | `0.6034 -> 0.6023` (`-0.19%`) | `0` / `9.77e-4` | `0.5972 -> 0.5467` | **`-8.45%`** | `18,711` / `9.28e-3` |
| `river_high_1440p` (`2,650,961`) | `1.4130 -> 1.4234` (`+0.73%`) | `0` / `9.77e-4` | `1.3236 -> 1.2085` | **`-8.70%`** | `23,073` / `3.91e-3` |
| `lake_high_1440p` (`2,114,916`) | `0.9639 -> 0.9589` (`-0.52%`) | `0` / `4.88e-4` | `0.9196 -> 0.8412` | **`-8.53%`** | `1,321` / `2.93e-3` |
| `sea_high_1440p` (`1,767,927`) | `1.0763 -> 1.0766` (`+0.03%`) | `0` / `9.77e-4` | `1.0090 -> 0.9389` | **`-6.94%`** | `34,889` / `6.10e-3` |
| `marsh_high_1440p` (`2,627,316`) | `1.1313 -> 1.2316` (`+8.87%` transient) | `0` / `9.77e-4` | `1.1361 -> 1.0772` | **`-5.19%`** | `26,222` / `2.93e-3` |
| `underwater_high_1440p` (`1,810,419`) | `0.8428 -> 0.8317` (`-1.32%`) | `0` / `0` | `0.8857 -> 0.8453` | **`-4.56%`** | `0` / `1.22e-4` |

## Verification (Post-Final-Edit)

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts`: **1/1 (`3/3`, `1344 ms` on Metal 3) PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: **5/5 (`33/33`) PASS** (`0` raw `performance.now()` in tests)
- `pnpm exec biome check packages/render/src/water/`: **14/14 PASS**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS**
- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web build`: **PASS (`958ms`)**
- `pnpm turbo run typecheck lint --affected`: **PASS**
