# 2026-12-09 — Phase 2 Metal 3 Optimization (`AmbientPass` & `HorizonOcclusionBaker`)

- **Tool / Model:** `light` (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/perf-736-render-ambient-gtao-phase2-metal3` (from `origin/main` `1ad33009`)
- **Refs:** `#736`, `#2280`
- **Owned files modified:**
  - `packages/render/src/ambient/horizon.wgsl`
  - `packages/render/src/ambient/gtao.wgsl`
  - `packages/render/src/ambient/pass.ts`
  - `packages/render/src/ambient/gtao.test.ts`
  - `packages/render/src/ambient/horizon.test.ts`

## What Changed

1. **`horizon.wgsl` (`csHorizon` LUT branch split):**
   - Replaced eager `select(vec2<i32>(round(dir * r)), HORIZON_OFFSETS[min(lutBase + s, 55u)], useLut)` (which forced every thread on default `steps <= 7u` to still evaluate 56 `round(dir * r)`, `r * 2.0`, and `min(..., 55u)` ops) with `if (useLut) { ... } else { ... }` reading `HORIZON_OFFSETS[lutBase + s]` directly.

2. **`gtao.wgsl` (`csGtao` & `sampleGtaoHorizon` ALU + register trim):**
   - Kept `csGtao` strictly in `f32` and at `@workgroup_size(8, 8)` (Metal 3 ablation confirmed `(8, 4)` lost `+1.4%..+16.4%` and `(16, 4)` lost `+5.1%..+21.5%` from 2D depth-cache locality loss, while `f16` inside `csGtao` introduced `maxD = 14` quantization drift).
   - `sampleGtaoHorizon`: early-returned `cosH` when `hCos <= cosH` before `distM`, `invW`, `w`, and `mix(cosFloor, hCos, w)` (`cosH >= cosFloor` invariant guarantees convex `mix` cannot exceed `cosH`).
   - `csGtao`: skipped `cos(dPhi)`/`sin(dPhi)` and slice division when `slices == 1u` (`DEFAULT_GTAO_CONFIG`), hoisted `stepScale = screenRadFull * invSteps * invSteps` out of the `j` step loop, and deferred `fastAcos(cosGamma)`, `minH1`, and `maxH2` inside `if (cosH1 > cosMinH1 || cosH2 > cosMaxH2)` (eliminating `fastAcos` on unoccluded surfaces and freeing 3 live registers across the raymarch loop).

3. **`gtao.wgsl` + `pass.ts` (`csTemporalBilateral` 8-tap unroll + conditional `shader-f16` shared tile):**
   - Unrolled the `3x3` bilateral neighborhood filter via `accumBilateralTap(...)` with precomputed `depthSigma`, `depthK = -INV_LN2 / (depthSigma * depthSigma)`, and `maxDiffZ = 2.2 * depthSigma`, eliminating nested `dy/dx` loop control, center `continue`, 16 `select(0.5, 1.0, ...)` ops, and 8 per-tap `invDepthSigma` multiplies.
   - Added `buildGtaoShaderWgsl(enableF16: boolean)` in `pass.ts` (`GTAO_SHADER_WGSL = buildGtaoShaderWgsl(false)` preserved for non-`f16` fallback / tests). When `device.features.has('shader-f16')` is true, `AmbientPass.init()` compiles with `enable f16;` and `alias bilat_v2 = vec2<f16>;` so `tileAoZ` (`array<bilat_v2, 100>`) halves workgroup shared memory from `800 B` to `400 B` losslessly (`auxIn` already stores `pack2x16float` half-floats), while keeping bilateral accumulation in `f32` (`bitDiffs = 0` vs `f16` accumulators' `44k` `+/-1` LSB drift).

4. **`pass.ts` (`csPackR8` interior fast path & `(16, 4)` workgroup):**
   - Switched `csPackR8` to `@workgroup_size(16, 4)` (matching `((halfW + 3) >> 2 + 15) >> 4, (halfH + 3) >> 2`) and added an interior fast path (`x0 + 3u < p.halfW && dims.x >= i32(p.halfW) && y < dims.y`) loading 4 packed `r32uint` texels directly without 4 `loadAoScalar` bounds checks or 4 `clamp()` calls.

## Measurements (Apple Metal 3 — Apple M4 Pro, Chromium `timestamp-query`, `shader-f16` enabled)

Interleaved ABBA (`batch=12`, `quartets=6`, warmed GPU clocks) vs `origin/main` (`1ad33009`), with `r8unorm` (`921,600` / `518,400` px) and `r32float` (`261,121` px) parity:

| Benchmark | Baseline p50 (ms) | Branch p50 (ms) | Delta | P25 Delta | Parity |
| --- | ---: | ---: | ---: | ---: | --- |
| `forest_1440p` | 0.2832 | 0.2786 | **-1.60%** | -1.48% | `bitDiffs = 0`, `gt2 = 0`, `maxD = 0` |
| `crevice_1440p` | 0.4205 | 0.3327 | **-20.88%** | -4.22% | `bitDiffs = 0`, `gt2 = 0`, `maxD = 0` |
| `open_sky_1440p` | 0.2235 | 0.2190 | **-1.99%** | -1.87% | `bitDiffs = 1`, `gt2 = 0`, `maxD = 1` |
| `forest_1080p` | 0.1514 | 0.1480 | **-2.23%** | -1.58% | `bitDiffs = 0`, `gt2 = 0`, `maxD = 0` |
| `horizon_511` | 0.1442 | 0.1130 | **-21.65%** | — | `bitDiffs = 0`, `maxAbs = 0` |

- Sub-pass X-ray (branch, Metal 3):
  - `forest_1440p`: `gtaoMs = 0.2376`, `denoiseMs = 0.0772`, `packMs = 0.0168`
  - `crevice_1440p`: `gtaoMs = 0.2641`, `denoiseMs = 0.0682`, `packMs = 0.0149`
  - `open_sky_1440p`: `gtaoMs = 0.1637`, `denoiseMs = 0.0604`, `packMs = 0.0147`
  - `forest_1080p`: `gtaoMs = 0.1097`, `denoiseMs = 0.0343`, `packMs = 0.0094`
- SwiftShader `f32` fallback parity (`hasF16: false`):
  - `forest_1440p`: `bitDiffs = 0`, `maxD = 0` (`365.30 -> 260.17 ms`, `-28.78%`)
  - `crevice_1440p`: `bitDiffs = 1`, `gt2 = 0`, `maxD = 1` (`194.25 -> 183.52 ms`, `-5.52%`)
  - `open_sky_1440p`: `bitDiffs = 0`, `maxD = 0`
  - `forest_1080p`: `bitDiffs = 0`, `maxD = 0`
  - `horizon_511`: `bitDiffs = 0`, `maxAbs = 0` (`18.15 -> 11.54 ms`, `-36.42%`)
- `node tools/bench/gpu-checks/render-ambient.ts --seconds=2` (`apple · metal-3`, 0 errors):
  - `hero-1440p-orbit`: `p50=0.783 p95=1.019 ms` (`compute-only` `p50=0.647 p95=0.982 ms`)
  - `hero-1080p-orbit`: `p50=0.472 p95=0.744 ms`
  - `laptop-1080p-bypass`: `0.000 ms`

## Verification

- `pnpm exec biome check --write packages/render/src/ambient/ docs/log/2026-12-09-perf-736-render-ambient-gtao-phase2-metal3.md`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/ambient/`
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ambient/pass.browser.test.ts src/ambient/wiring.browser.test.ts` (Apple Metal 3: `2/2` files, `11/11` tests PASS)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
