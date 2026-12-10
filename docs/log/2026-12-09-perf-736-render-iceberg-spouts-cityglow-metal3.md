# Session Log: Phase-4 Metal 3 GPU Optimization (`IcebergDriftPass`, `OceanSpoutsPass`, `CylinderCityglowPass`, `SeaTrafficPass` Pareto)

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`gemini-flash-next`, `@render-sky` worker)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-iceberg-spouts-cityglow-metal3`

## Summary

Completed deep hardware Apple Metal 3 GPU profiling, parity verification (`rgba16float`, `<= 1e-3`, `0` NaNs, `0` validation errors), and pure-`f32` fallback checks across four assigned render passes:

1. **`IcebergDriftPass` (`packages/render/src/iceberg-drift/`) — Optimized (`-14.23%..-15.78%`)**
   - Moved flat-faceted per-face shading (`baseRgb` for snow cap, ice flank, and submerged shelf, plus `0.4 + 0.6 * ambGain`) from `@fragment` `fs` into `@vertex` `vs` (`f32`) via `VOut.baseAndPart` (`ibvec4`) and replaced `discard;` with `return vec4<f32>(0.0);` under fixed additive/premultiplied blending (`one` / `one-minus-src-alpha`), eliminating per-fragment normal normalization and sun dot products while keeping pure-`f32` fallback (`enable f16;` -> `f32`) intact.
   - Hygiene in `packages/render/src/iceberg-drift/pass.ts`: added `!ctx?.view || !ctx.frameUniforms` and standalone `!ctx.colorView || !ctx.depthView || !ctx.encoder` guards, standalone 5-arg `applySharedColorViewport(..., hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)`, and attachment view cleanup on `#destroyResources()`.

2. **`OceanSpoutsPass` (`packages/render/src/ocean-spouts/`) — Optimized (`-5.19%..-7.05%` `f16`)**
   - Replaced `discard;` with `return vec4<f32>(0.0);` (`one` / `one-minus-src-alpha` fixed pipeline) to unblock Metal 3 early-Z/TBDR scheduling, and narrowed color palette / premultiplied composite math in `fsOceanSpout` to `osf16` / `osvec3` (`enable f16;` with pure-`f32` fallback) while leaving `f32` quad SDFs, vertex `traits`, and `optics` (`sin`/`cos` & `lifeU`) in `f32` so parity stays `100.0000%`.
   - Root-cause finding: moving `traits.y` (`lifeU`) or `optics` SDF intermediates to `f16` introduces >1e-3 pixel drift on whale fluke silhouettes (and baseline `OS_0` `f16` vs `f32` alone exhibited `1,318` diffs / `99.9523%` from `lifeU` rounding), whereas keeping SDF math in `f32` with `osf16` color/composite + no-`discard` holds `100.0000% <= 1e-3` against baseline.
   - Hygiene in `packages/render/src/ocean-spouts/pass.ts`: added `!ctx?.view || !ctx.frameUniforms` and standalone `!ctx.colorView || !ctx.depthView || !ctx.encoder` guards, plus standalone 5-arg `applySharedColorViewport(..., hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)`.

3. **`CylinderCityglowPass` (`packages/render/src/cylinder-cityglow/`) — Optimized (`-5.06%..-5.55%`)**
   - Changed binding `1` uniform visibility to `SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT` so `vs` precomputes interpolated `VOut.rawDir` instead of reconstructing `rawDir` per fragment, removing per-fragment `inverseSqrt` + unit normalize by evaluating `cgCylinderHit` in scale-invariant unnormalized `rawDir` space (`hitRaw.tHull * dirLen`, `hitRaw.tCap * dirLen`, `tAxisRaw = hitRaw.b / a`).
   - Eliminated redundant dot products and `inverseSqrt` in section 2 by reusing `hitRaw.a` and `hitRaw.b`, applying an early rejection `xRc * xRc < 0.0196 * a` before `tAxisRaw` / `sqrt`, converting Gaussian `exp(...)` evaluations to clamped `exp2(... * CG_LOG2E)`, and folding low-dynamic-range city/beacon blends into `cg_f` (`f16` on `hasF16`, pure `f32` fallback preserved).
   - Hygiene in `packages/render/src/cylinder-cityglow/{pass.ts,model.ts,pass.test.ts,pass.browser.test.ts}`: removed `performance.now()` / `lastEncodeCpuMs` from `pass.ts`, added `!ctx.frameUniforms` and standalone render-pass guards, upgraded both coalesced and standalone `beginRenderPass` calls to 5-arg `applySharedColorViewport(..., ctx.width, ctx.height)` inside nested `try/finally`, migrated warm-frame browser timing in `pass.browser.test.ts` to `@arcward/perfkit` `measureBudget`, and scrubbed legacy IP terminology (`model.ts`, `pass.test.ts`, `pass.browser.test.ts`).

4. **`SeaTrafficPass` (`packages/render/src/sea-traffic/`) — Pareto-Optimal (`0` edits)**
   - Hardware Metal 3 profiling measured `0.0099 ms` (`1440p`) and `0.0063 ms` (`1080p`) with `< 1 us` FS ALU cost and `ST_2_opt_f16` at `+0.21% / +0.10%` vs baseline, well below the `>= 5%` threshold; left untouched (`0` churn).

## Apple Metal 3 Hardware Verification (`apple metal-3`, `hasF16: true`, `gpuErrors: []`)

Final live-worktree shader ABBA + `rgba16float` parity (`verify-phase4-final.mjs` vs base WGSL):

| Case | Baseline -> Optimized (ms) | Net Median | p10 | `<= 1e-3` Parity (`gt1e3`, `max`, `nans`) |
| --- | --- | --- | --- | --- |
| `IB_1440_f16` | `0.2033 -> 0.1737` | `-14.61%` | `-14.84%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `IB_1080_f16` | `0.1228 -> 0.1052` | `-14.23%` | `-13.85%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `IB_1440_f32` | `0.2016 -> 0.1732` | `-14.56%` | `-15.00%` | `100.0000%` (`0`, `0.00049`, `0`) |
| `IB_1080_f32` | `0.1238 -> 0.1041` | `-15.78%` | `-14.47%` | `100.0000%` (`0`, `0.00049`, `0`) |
| `OS_1440_f16` | `0.1363 -> 0.1290` | `-5.19%` | `-6.16%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `OS_1080_f16` | `0.0767 -> 0.0711` | `-7.05%` | `-7.35%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `OS_1440_f32` | `0.1394 -> 0.1315` | `-4.87%` | `-4.42%` | `100.0000%` (`0`, `0.00000`, `0`) |
| `OS_1080_f32` | `0.0770 -> 0.0742` | `-3.68%` | `-3.31%` | `100.0000%` (`0`, `0.00000`, `0`) |
| `CG_1440_f16` | `0.1745 -> 0.1649` | `-5.55%` | `-5.51%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `CG_1080_f16` | `0.0988 -> 0.0937` | `-5.26%` | `-5.25%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `CG_1440_f32` | `0.1751 -> 0.1657` | `-5.29%` | `-5.21%` | `100.0000%` (`0`, `0.00024`, `0`) |
| `CG_1080_f32` | `0.0991 -> 0.0941` | `-5.06%` | `-5.35%` | `100.0000%` (`0`, `0.00024`, `0`) |

Browser WebGPU suite on Metal 3 (`chromium-isolated --no-file-parallelism`):
- `src/ocean-spouts/pass.browser.test.ts` (3 tests): `p50=0.1223 ms`, `p95=0.1258 ms` (`f16=true`, `sw=false`, `pods=14`, `drawn=28`, `calls=1`)
- `src/iceberg-drift/pass.browser.test.ts` (2 tests): `p50=0.1035 ms`, `p95=0.1077 ms` (`f16=true`, `sw=false`, `bergs=64`, `calls=1`)
- `src/cylinder-cityglow/pass.browser.test.ts` (2 tests): warm frame `0.0250 ms` (`f16=true`, `software=false`)
- `src/wgsl/wgsl-compile.browser.test.ts` (1 test): PASS (`4/4` files, `8/8` tests in `1.91s`)

## Checks

- `./node_modules/.bin/biome check` across `cylinder-cityglow`, `ocean-spouts`, `iceberg-drift`, and log: PASS
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/cylinder-cityglow/ src/ocean-spouts/ src/iceberg-drift/`: `3/3` files, `18/18` tests PASS
- `node tools/check/src/cli.ts`: all 17 checks PASS
- `pnpm --filter @arcward/web run build`: PASS (`1,871` modules)
