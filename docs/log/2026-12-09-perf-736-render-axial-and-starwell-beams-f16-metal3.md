# Log: AxialBeamsPass & StarwellBeamsPass Apple Metal 3 Optimization (`Refs #736, #2280`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-flash-next]` (`light`)
- **Branch:** `antigravity/perf-736-render-axial-and-starwell-beams-f16-metal3`
- **Scope:** Strictly `packages/render/src/axial-beams/*`, `packages/render/src/starwell-beams/*`, and this log (`0` edits to `packages/core`, `index.ts`, `apps/`, or lockfiles).

## Summary of Changes

### 1. `AxialBeamsPass` (`packages/render/src/axial-beams/*`)
- **WGSL & pipeline specialization (`axial-beams.wgsl`, `pass.ts`):**
  - Replaced `shader-f16` runtime branching and fragment ray-unprojection with `override AB_OPTION_B: bool = true` specialized pipelines (`#pipelineOptB`/`#readOnlyDepthOptB` vs `#pipelineOptA`/`#readOnlyDepthOptA`, compiled in parallel pairs after binding `@binding(1)` to `VERTEX | FRAGMENT` for precomputing `out.ray` in `vs`).
  - Hoisted early reversed-Z occlusion reject before `abCylinderMaxT(...)`, wrapped `timePhase` in `f32` via `abWrapPhase` before raymarch (`t`, `qx`, `qz`, `uNorm` stepped incrementally with `stepT`, `dQx`, `dQz`, `dUNorm`), kept steep window gates (`abWindowGate`, `smoothstep(0.50, 0.57, ...)` ~21x slope) in `f32` to preserve strict `>= 99.999% <= 1e-3` precision even at `timeS = 3500`, and kept bounded `exp2`, `sqrt`, and wrapped trig in `ab_f` (`f16`) with `0` `pow()` / derivatives / NaNs.
- **CPU encode hygiene & viewport safety (`model.ts`, `pass.ts`):**
  - Eliminated per-frame `makeSkyCameraSetup()` and `AxialBeamsPackResult` heap allocations (`packAxialBeamsInto` reuses pre-allocated `scratch.result` and computes scalar camera basis vectors inline).
  - Removed raw `performance.now()` / `lastEncodeCpuMs` from `encode()`.
  - Added 5-argument `applySharedColorViewport(...)` + nested `try/finally` (`rp.end()` + `#colorAttachment.view = undefined`) on both coalesced and standalone render-pass paths.
- **Tests (`pass.test.ts`, `pass.browser.test.ts`):**
  - Added unit checks for `scratch.result` reuse, `@binding(1)` `VERTEX | FRAGMENT` visibility, 4 specialized `AB_OPTION_B` pipelines, 5-arg standalone `applySharedColorViewport`, and `rp.end()` throw cleanup.
  - Migrated browser timing checks from `lastEncodeCpuMs` to `@arcward/perfkit` `measureBudget` plus Metal 3 `timestamp-query` GPU pass timing (`1080p` CI cap `12.0 ms`, real budget `<= 1.2 ms`) and `f32`/`shader-f16` `getCompilationInfo()` validation.

### 2. `StarwellBeamsPass` (`packages/render/src/starwell-beams/*`)
- **Metal 3 shader ablation result (kept Pareto-optimal pure-`f32` `READ_ONLY_DEPTH_STENCIL` shader):**
  - Unbiased Apple Metal 3 ABBA + `rgba16float` parity ablation (`verify-starwell-v7`, 12 interleaved ABBA quads across `1440_open`, `1440_occ50`, `1440_t3500`, `1080_open`, `gpuErrors: []`) showed `StarwellBeamsPass` is already tiny (`~0.029–0.068 ms` at `1080p`, `~0.080–0.097 ms` at `1440p`): replacing `READ_ONLY_DEPTH_STENCIL` (`depthCompare: 'always'` + `textureLoad`) with `SW_USE_DEPTH_TEX = 0` (`depthCompare: 'greater-equal'`) regressed `+16.6%` (`0.0799 -> 0.0919 ms`) on `1440_open` and clamping output via `sw_vec3` `f16` truncated `t=3500` to `99.9884%` (`1,709 > 1e-3`, `maxAbs = 1.953e-3`) vs `100.0000%` (`0 > 1e-3`, `maxAbs = 9.77e-4`) in `f32`. Reverted `beams.wgsl` and pipeline specialization cleanly so `0` parity/perf regression ships.
- **Pass hygiene & test coverage (`pass.ts`, `pass.test.ts`, `pass.browser.test.ts`):**
  - Fixed standalone `beginRenderPass` fallback to apply 5-arg `applySharedColorViewport(...)` (`internalWidth`/`internalHeight`) inside nested `try/finally` (`rp.end()` + `#colorAttachment.view = undefined`).
  - Added Node unit assertions for 5-arg standalone viewport & `rp.end()` throw cleanup, and added browser checks for coalesced `depthReadOnly: true` depth occlusion (`sumRgb === 0`), clean `STARWELL_BEAMS_SHADER_WGSL` compilation, and `1080p` Apple Metal 3 GPU `timestamp-query` verification.

## Measured Apple Metal 3 Results

### `AxialBeamsPass` Metal 3 ABBA (`ab_v4_win32_trig16` vs baseline `ab_base_f16`)
| Scenario | Baseline (`ms`) | Optimized (`ms`) | Speedup | Parity (`<= 1e-3`) | `> 1e-3` | `NaN` | Max Abs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ab_1440_optB` (`2560x1440`) | `1.7565` | `1.5419` | **`-11.7%`** | `99.99999%` | `1` (`0 > 2e-3`) | `0` | `1.22e-3` |
| `ab_1440_optB_t3500` (`t = 3500 s`) | `1.7812` | `1.5003` | **`-17.5%`** | `99.99999%` | `2` (`0 > 2e-3`) | `0` | `1.22e-3` |
| `ab_1440_optA` (`2560x1440`) | `0.8717` | `0.5459` | **`-35.4%`** | `100.00000%` | `0` | `0` | `7.32e-4` |
| `ab_1080_optB` (`1920x1080`) | `0.9952` | `0.8486` | **`-11.4%`** | `100.00000%` | `0` | `0` | `9.77e-4` |

### Checks Run After Final Code & Log Edits
- **Biome:** `pnpm exec biome check packages/render/src/axial-beams packages/render/src/starwell-beams` (`Checked 9 files in 37ms. No fixes applied.`).
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` (exit `0`).
- **Node unit tests:** `pnpm --filter @arcward/render exec vitest run --project node src/axial-beams/ src/starwell-beams/` (`2/2` files, `9/9` passed; `[axial-beams] packAxialBeamsInto normalised=763.5 ns/frame`).
- **Metal 3 `chromium-isolated` browser tests (`CI=1`):** `src/axial-beams/pass.browser.test.ts`, `src/starwell-beams/pass.browser.test.ts`, `src/wgsl/wgsl-compile.browser.test.ts` — **`3/3` files, `6/6` tests passed** in `1.98s` (post final TS/WGSL edit):
  - `[starwell-beams] measureBudget normalisedMs=0.800 ms`
  - `[starwell-beams metal3 1920x1080] sw=false p50=0.0287ms p95=0.0317ms (n=16)`
  - `[axial-beams] 1080p high frame encode normalisedMs=0.0850 ms (f16=true, sw=false)`
  - `[axial-beams metal3 1920x1080] f16=true sw=false p50=0.8437ms p95=1.1792ms (n=16)`
  - `wgsl/wgsl-compile.browser.test.ts` (`1/1`, `51ms`)
- **Repo guards & production build:** `node tools/check/src/cli.ts` (`16/16` passed) and `pnpm --filter @arcward/web build` (`1803` modules built in `2.29s`).
