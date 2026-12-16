# 2026-12-15 perf-render-cpu-atmos-luts: hoist & vectorize atmosphere-hifi CPU LUT builders

Who: `[antigravity render-taa]`. Issue #6675 (Refs #5376).

Started on `origin/main@8afc4a025`.

## Root cause & optimization targets

Profiling `@arcward/render` CPU benchmarks (`pnpm --filter @arcward/render bench`) and unit budgets (`packages/render/src/atmosphere-hifi/wasm.test.ts`) identified the three `@arcward/render/src/atmosphere-hifi` CPU LUT builders as the dominant CPU hot path on `origin/main@8afc4a025`:

1. **`buildMultiScatterLutCpu` (`22.91 ms` WASM at `32x32, 20`)** evaluated `(h, d, s)` medium density, optical depth, `exp`, and `f_ms` redundantly across all `size` sun zenith columns `i`, and interpolated `sampleTransmittanceLutCpu(0, sunCosZenith)` inside the inner `(j, d, s)` loop rather than hoisting view-ray integration per `(j, d)` and baking row-major `transTable[y][i]` + `sunHorizonVis <= 0` active-column slicing.
2. **`buildSkyViewLutCpu` (`9.38 ms` WASM at `192x96, 24`, `4.8871 ms` TS / `0.2805 ms` WASM at `64x32`)** evaluated the elevation-only ray march (medium extinction, `sampleTransmittanceLutCpu`, `sampleMultiScatterCpu`, `vecRay`, `vecMie`, `vecOth`) across every azimuth texel `i`, rather than hoisting `rayleighPhase(mu)` and `miePhaseCornetteShanks(mu, mieG)` outside the `s`-loop (`O(w * h * steps)` collapsed to `O(h * steps + w * h)`).
3. **`buildTransmittanceLutCpu` (`12.7049 ms` TS / `0.9508 ms` WASM at `128x32`)** branched/re-evaluated medium density and scalar/redundant `exp` across clamped ground rays instead of combining analytical clamped step count `k` with a single `f32x4` geometric exponential recurrence (`1` SIMD `$exp4` per texel).

## Changes (strictly inside `packages/render/src/atmosphere-hifi/**`)

- **`packages/render/src/atmosphere-hifi/wasm/luts-kernel.wat`, `luts-kernel.wasm`, `bytes.ts`**:
  - `buildTransmittanceLut`: single masked `f32x4` SIMD recurrence (1 `$exp4` per texel) with analytical clamped ground-ray step count.
  - `buildMultiScatterLut`: hoists `(j, d, s)` medium / `$stepInteg4` / `fMs` evaluation across all `size` `sunCos` columns, pre-bakes row-major `transTable[y][i]`, hoists downward ground-bounce `accG` to row end, and skips `sunHorizonVis <= 0` columns via `firstActive`.
  - `buildSkyViewLut`: factors `rayleighPhase` and `miePhaseCornetteShanks` out of the elevation ray-march loop (`vecRay`, `vecMie`, `vecOth`), using precomputed `azPtr` / `rowPtr` buffers (`$sinTurns` removed).
- **`packages/render/src/atmosphere-hifi/wasm/index.ts` (`446 <= 600` LOC)**: kept type-only `import type { HifiAtmosParams } from '../model.ts'` (zero transitive `@arcward/content` runtime imports under bare Node), updated `packParams` with precomputed reciprocal scales and phase constants, added 4-arg `buildMultiScatterLut` dispatch (`sunVisBuf`/`gScaleBuf`/`transUBuf`), and updated `buildSkyViewLutWasm` azimuth/row pointer setup.
- **`packages/render/src/atmosphere-hifi/luts-cpu.ts` (`525 <= 600` LOC, new) & `packages/render/src/atmosphere-hifi/luts.ts` (`593 <= 600` LOC)**: extracted and algebraically factored pure-TS CPU fallbacks (`buildTransmittanceLutCpuTsCore`, `buildMultiScatterLutCpuTsCore`, `buildSkyViewLutCpuTsCore`) while keeping `luts.ts` under the 600-LOC ceiling and preserving all scalar point evaluators (`integrateSlabTransmittanceCpu`, `evalMultiScatterPointCpu`, `integrateSkyRayCpu`).
- **`packages/render/src/atmosphere-hifi/wasm.test.ts` (`315 <= 600` LOC)**: expanded `WebAssembly === undefined` fallback verification to `buildSkyViewLutCpu`, and added strict parity checks against scalar point formulas across `'great'` & `'orbital'`, non-multiple-of-4 `steps=[1,2,3,5,17]`, `size=1`, and `1x1` LUT bounds.

## Design 70 WASM Budget & Residency

- Binary size: **`4,086 B`** (`<= 4,096 B` cap; verified by `node packages/render/src/atmosphere-hifi/wasm/build.ts --check`).
- ISA: Fixed-Width 128-bit `v128` SIMD (`f32x4` / `i32x4`), `0` Relaxed SIMD (`f32x4.relaxed_*`), `0` imports.
- Linear memory residency: **`6` initial pages (`384 KiB`)** / `256` max pages (`<= 1 MiB` Design 70 ceiling; growth ratio `96.2x`).
- Cold `WebAssembly.Module` + `WebAssembly.Instance` latency (Node Vite SSR median/cold probe): **`0.1218 ms`**.
- Amortization (`N_amortize = 1` call): single call saves `0.2780 ms` on Transmittance (`0.4346 -> 0.1566 ms`), `2.7494 ms` on MultiScatter (`4.1233 -> 1.3739 ms`), and `0.4739 ms` on SkyView (`0.6150 -> 0.1411 ms`) over already-hoisted TS.

## Benchmarks & Measurements

### 1. Vitest `bench` (`pnpm --filter @arcward/render bench`)

| Benchmark | Baseline TS (`origin/main@8afc4a025`) | After TS (`luts-cpu.ts`) | TS Speedup | Baseline WASM | After WASM SIMD | WASM Speedup |
| --- | --- | --- | --- | --- | --- | --- |
| `atmosHifi.transmittance 128x32` | `12.7049 ms` | `0.4656 ms` | **`27.29x`** | `0.9508 ms` | `0.1420 ms` | **`6.70x`** |
| `atmosHifi.skyView 64x32` | `4.8871 ms` | `0.0629 ms` | **`77.70x`** | `0.2805 ms` | `0.0134 ms` | **`20.93x`** |

### 2. Hero LUT sizes (Node + Vite SSR median of 25 runs after 3 warmup, `great` preset)

| LUT (`width x height, steps`) | Baseline WASM (`wasm.test.ts` on `origin/main`) | After Hoisted TS | After WASM SIMD | Speedup vs Baseline WASM | TS/WASM |
| --- | --- | --- | --- | --- | --- |
| Transmittance (`128x32, 48`) | `0.82 ms` | `0.4346 ms` | `0.1566 ms` | **`5.24x`** | `2.78x` |
| MultiScatter (`32x32, 20`) | `22.91 ms` | `4.1233 ms` | `1.3739 ms` | **`16.68x`** | `3.00x` |
| SkyView (`192x96, 24`) | `9.38 ms` | `0.6150 ms` | `0.1411 ms` | **`66.48x`** | `4.36x` |
| **Total (3 LUTs)** | **`33.11 ms`** | **`5.1729 ms`** | **`1.6716 ms`** | **`19.81x`** | **`3.09x`** |

### 3. `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/wasm.test.ts src/atmosphere-hifi/luts.test.ts`

- Result: `2/2` test files, `10/10` tests passed (`169ms`).
- `measureBudget` (`wasm.test.ts`): `[atmosphere-hifi-wasm] trans=0.15ms ms=1.40ms sv=0.14ms (factor=1.00)` (`1.69 ms` total, **`19.59x`** faster than `33.11 ms` baseline).

## Checks

- `node packages/render/src/atmosphere-hifi/wasm/build.ts --check`: PASS (`4086 bytes <= 4096`).
- `npx biome check packages/render/src/atmosphere-hifi`: PASS (`33` files, `0` warnings, `0` errors).
- `pnpm --filter @arcward/tool-check test` (`787ff00d1`): PASS (`31/31` files, `232/232` tests, including `wasm-simd-fallback.test.ts` `2/2`).
- Stage 1 (`pnpm check --strict --browser=none` on `787ff00d1`): **`pnpm check passed on 787ff00d1 in 40 s`** (`repo checks: passed in 3.8 s`, `7/7` tasks, `@arcward/render:test:node` `340/340` / `2,523/2,523`, `@arcward/web:test:node` `474/474` / `2,898/2,898`, `bundle-budget: passed`).
- Stage 2 (`bf21fe222`, merged `origin/main@a965f4cbe`):
  - `Workers Builds: arcward`: `completed / success`.
  - `pnpm check --strict`: **`pnpm check passed on bf21fe222 in 94 s`** (`repo checks: passed in 4.8 s`, `@arcward/render:test:node` `341/341` / `2,528/2,528`, `@arcward/web:test:node` `474/474` / `2,898/2,898`, `bundle-budget: passed`, `@arcward/render:test:browser` `187 passed | 1 skipped (188)` files / `578 passed | 1 skipped (579)` tests in `52.0 s`, `0` failures, `0` reruns).
  - `env -u CI pnpm --filter @arcward/tool-bench test:browser` (`apple · metal-3`): **`17/17` passed in `22.08 s`** (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.22%`, `ref-into-the-ground` `0.03%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.30%`; intermittent visual settle variance on intermediate runs filed in `#6680`).
- Final merged exact-head (`origin/main@a1b645dcc`) `pnpm check --strict` receipt posted as comment on `PR #6676`.
