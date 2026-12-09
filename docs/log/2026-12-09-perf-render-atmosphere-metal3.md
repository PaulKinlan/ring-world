# 2026-12-09 — Real Apple Metal 3 Hardware Audit & Optimization of `AtmospherePass`

- **Agent / Tool:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Branch:** `antigravity/perf-render-atmosphere-metal3`
- **Refs:** `#295`, `#736`

## Summary

Profiled default-on `AtmospherePass` (`PASS_ORDER.atmosphere = 300`, `depthReadOnly: true`, `rgba16float` HDR blend) on real **Apple Metal 3** (`chromium --headless`, WebGPU `timestamp-query`), isolated where its cost sits vs an empty Null pass, tested twilight blend vs inline dual-LUT sampling, and shipped zero-regression LUT + screen-shader micro-optimizations with bit-exact screen output parity.

## Hardware Measurements (`apple · metal-3`, `hasTs = true`, `0` uncaptured/page errors)

### 1. Baseline Standalone Pass Profile (`probe-atmo-metal3.ts`, `88` frames, `n = 80`)

| Pass / Depth Profile | `1080p` p50 (ms) | `1440p` p50 (ms) | Notes |
| --- | ---: | ---: | --- |
| `Null` (load/store `rgba16float`, `depthReadOnly: true`) | `0.076` | `0.149` | Tile load/store + TBDR floor |
| `sky-only (d=0, early-Z)` | `0.068` | — | Hardware `depthCompare: 'less'` rejects sky |
| `50% ground / 50% sky` | `0.089` | `0.164` | `+0.013 ms` (`1080p`) / `+0.015 ms` (`1440p`) over Null |
| `100% near-ground (d=0.05)` | `0.106` | — | `+0.030 ms` over Null |
| `100% far-arch (d=0.0001)` | `0.103` | `0.176` | `+0.027 ms` over Null |
| `twilight + blend` | `0.128` | — | Includes `256x64` LUT blend pass |

### 2. Twilight Pre-Blend vs Inline Dual-LUT (`ablate-atmo-twilight-metal3.ts`)

| Variant | `1080p` (ms) | `1440p` (ms) | Decision |
| --- | ---: | ---: | --- |
| Pre-blended `#blendedScatterTex` (1 LUT fetch) | `0.117–0.123` | `0.228–0.235` | **Keep `#blendPipeline`** (fastest at `1080p`, preserves `pass.browser.test.ts` behavior) |
| Inline `dayScatter + warmth * warmDelta` (2 LUT fetches) | `0.132` | `0.196` | Rejected (`1080p` regression + extra binding) |

### 3. Shader ALU Ablation & Intra-Frame ABBA Comparison (`ab-v2-atmo-metal3.ts`, `n = 30` paired frames, `8x` overdraw)

| Comparison | `A` med (ms) | `B` med (ms) | Paired Delta (ms) | Paired Delta (%) |
| --- | ---: | ---: | ---: | ---: |
| `calib_v0_vs_v0` (`1440p 8x`, noise floor) | `1.752` | `1.773` | `+0.0176` | `+1.00%` |
| `V0` (`origin/main`) vs `V1` (`select+vec4` + `inverseSqrt` + `atmosFastLutUv`, `1440p 8x`) | `1.871` | `1.839` | `-0.0109` | `-0.58%` (`-1.4 us/draw`) |
| `V0` vs `V2` (`if-DCE+vec3`, `1440p 8x`) | `2.072` | `2.054` | `-0.0081` | `-0.39%` |
| `V0` vs `V3` (`if-DCE+vec4`, `1440p 8x`) | `2.014` | `1.993` | `-0.0104` | `-0.52%` |
| `V0` vs `V2` (`1080p 8x`) | `1.337` | `1.388` | `-0.0001` | `-0.01%` |
| `V0` vs `V3` (`1080p 8x`) | `1.541` | `1.588` | `-0.0066` | `-0.43%` |

- **Post-edit live `AtmospherePass.encode()` (`verify-atmo-final-metal3.ts`, `GPUQuerySet` `n = 32` consecutive frames):** `cpuEncodeUs = 5.50 us` (`200` calls warm); `1080p 50/50 = 0.136 ms` (p50) / `0.354 ms` (p95); `1080p far-arch = 0.174 ms` (p50) / `0.377 ms` (p95); `1440p far-arch = 0.199 ms` (p50) / `0.386 ms` (p95).
- **Root-cause takeaway:** Following `#298`, `#1606`, and `#2080`, `AtmospherePass` fragment ALU is already at Apple Metal 3's `rgba16float` tile load/store TBDR floor (`~0.027–0.030 ms` over a Null pass at `1080p`, `< 2 us/draw` ALU delta even at 8x overdraw). No risky architectural changes (e.g. half-res depth bilateral upsampling) are warranted.

## Changes Made

1. **`packages/render/src/atmosphere/lut.ts`:** Exported `ATMOS_LUT_U_SCALE`, `ATMOS_LUT_U_BIAS`, `ATMOS_LUT_V_SCALE`, `ATMOS_LUT_V_BIAS` and added `atmosFastLutUv(m1, sunCos)` using `fma(...)` for single-pass warp + texel-center UV mapping; replaced `(ATMOS_LUT_M_HALF + ATMOS_LUT_WARP_K * m)` with `fma` in `atmosAirmassToLutU`.
2. **`packages/render/src/atmosphere/lut.wgsl`:** Factored shared `T`, `scatter`, `dayCol`, `rayleigh`, `mie`, `scale`, and `wAmt` once per texel instead of evaluating `skyNearAtmosphere` three separate times, cutting `exp()` evaluations per LUT texel from `9 -> 4`.
3. **`packages/render/src/atmosphere/atmosphere.wgsl` & `packages/render/src/atmosphere/pass.ts`:**
   - Widened uniform `binding 1` visibility to `GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT` and packed `1 / airThicknessM` into unused `atmos.cam1.y` (`d[5]`).
   - Moved `dot(ray, sunDir)` to `@vertex fn vs` (`@location(0) raySun: vec4<f32>`), replaced `length(ray)` + division with `dot(ray, ray)` + `inverseSqrt`, used precomputed `atmos.cam1.y` with `select(..., 1.0 / max(airThicknessM, 1e-6), ATMOS_SLAB_MODE == 0u && atmos.cam1.y <= 0.0)` preserving external raw `mode 0` safety and `pass.test.ts` WGSL guards, and switched `evalNearSlabLut` to `atmosFastLutUv`.
4. **`packages/render/src/atmosphere/lut.test.ts` & `packages/render/src/atmosphere/pass.test.ts`:** Added assertions verifying FMA LUT scale/bias equivalence vs `texelCenterUv`, uniform `d[5] == 1 / ringAirThicknessM(baseRing)`, and WGSL guards (`atmosFastLutUv(`, `@location(0) raySun: vec4<f32>`). Zero edits to `pass.browser.test.ts`.

## Parity & Verification

- **LUT `rgba16float` parity (`verify-atmo-final-metal3.ts`, `tuned` & `small`, `16,384` texels):**
  - `transmittance`: `0 / 16,384 (0.00%)`, `maxAbsDiff = 0`
  - `dayScatter`: `4 / 16,384 (0.024%)`, `maxAbsDiff = 6.10e-5` (1 `f16` ULP from `f32` factorization)
  - `warmDelta`: `276 / 16,384 (1.68%)`, `maxAbsDiff = 1.22e-4` (1 `f16` ULP)
- **Screen `rgba16float` parity (`verify-atmo-final-metal3.ts`, `960x540 = 518,400` px/scene across `tuned day h=25`, `tuned twilight h=25`, `tuned above-air h=50km`):**
  - `origin/main` vs current shader: **`0 / 518,400 (0.00%)`**, `maxAbsDiff = 0`, `nonFinite = 0` on all 3 scenes.
  - `origin/main` vs live `AtmospherePass.encode()`: **`0 / 518,400 (0.00%)`**, `maxAbsDiff = 0`, `nonFinite = 0` on all 3 scenes.
- **Browser WebGPU tests (`chromium-isolated`, Metal 3):** `src/atmosphere/pass.browser.test.ts` **`1/1 (7/7)` PASS** (`golden atmos-seam-128x72.json: 0.00% pixels differ`, harness CPU print `0.490 ms`).
- **Post-log off-GPU checks (clean PASS):** `biome check` (`4` TS files `0` fixes), `@arcward/render tsc --noEmit`, `node tools/check/src/cli.ts` (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`), `pnpm turbo run typecheck lint --affected` (`12/12` in `1.195s`), `@arcward/render` Node Vitest **`127/127 (845/845)`** (`4.29s`), `pnpm --filter @arcward/web run build` (`632ms`).
