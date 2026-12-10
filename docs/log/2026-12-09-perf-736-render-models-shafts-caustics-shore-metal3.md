# 2026-12-09 — Metal 3 X-ray Profiling & `pass.ts` Guard Hygiene: `models`, `sun-shafts`, `water-caustics`, `shore-glow` (`Refs #736, #2280`)

**Agent / Model:** `render-terrain` (`antigravity`, branch `antigravity/perf-736-render-models-shafts-caustics-shore-metal3`, base `74289afe35a847a2d1a007716e806446b6141f7c`)

## Summary

Profiled all 4 passes on real **Apple Metal 3** (`vendor: "apple"`, `architecture: "metal-3"`, `hasF16: true`, `hasTs: true`, `channel: 'chromium'`, `sw=false`, serialized `[gpu-lock]` slot, clock-locked single-submit ABBA with `self` `A_dup` noise gate, `rgba16float` parity gate `>= 99.99% <= 1e-3`, `0` NaNs):

1. **All 4 `.wgsl` shaders are Pareto (`< 5%` lossless headroom -> `0` `.wgsl` edits):**
   - `models` (`model.wgsl.ts`, `material/material.wgsl.ts`): prior work already landed `mmPcg3`, `modelSurfaceCore`, VS `jitMul`, `MODEL_MACRO_ONLY`, and partial `f16` `hemi`/`IBL` (`-8.1%..-11.5%`). Across R1–R3 (`2560x1440_close`, `2,262,293` active px, `3` draws, `2.456–2.578 ms` IQM / `2.824–2.926 ms` P50; `1920x1080_close`, `1,272,548` active px, `1.397–1.420 ms` IQM / `1.634–1.678 ms` P50), all parity-safe candidates (`100% <= 1e-3`, `0` NaNs) measured `< 1%` (`c_shadow_first`: `-0.03%`; `c_lit_f16`: `+0.11%`; `c_mat_f16`: `-0.13%` `1440p` / `+0.24%` `1080p`; `c_noise_hoist`: `-0.22%` `1440p` / `+0.08%` `1080p`; `c_fbm_loop`: `+0.44%` / `+0.91%`; `c_hoist_loop`: `+0.59%` / `+0.58%`).
   - `sun-shafts` (`sun-shafts.wgsl`): prior work already landed `2x6` `textureLoad`, `SS_SUN_IN_BOUNDS`, and `sf16` (`-12.7%..-35.7%`). R1/R2 X-ray showed `x_noop` (`-20.36%..-23.08%`) == `x_no_depth` (`-24.52%` `pairMedPct` `1440p`), confirming ~`76%` is fixed TBDR `rgba16float` load/store/blend (`0.794–0.801 ms` IQM `1440p`; `0.373 ms` `1080p`) and ~`24%` is the 12 depth `textureLoad` calls (`x_no_fg`: `-0.34%..-0.38%`, `c_step_inc`: `-0.04%..+0.03%`).
   - `water-caustics` (`water-caustics.wgsl`): prior work already landed `5` wave `dot()` FMAs, trig angle-addition, flat varyings, and `wcf16`/`wcvec3` (`-7.8%..-10.8%`). R1 (`128` patches, `0.349 ms` IQM `1440p` / `0.200 ms` `1080p`) showed `x_noop` `-23.61%` / `-24.33%`, `x_no_trig` only `-3.45%` / `-3.93%`, and `c_hoist_disp` regressed `+3.88%` / `+3.36%` (`pairMedPct`).
   - `shore-glow` (`shore-glow.wgsl`): prior work already landed 6-vert near-clipped AABB quad + `farZ` (`-6.25%..-60.18%` bit-exact). R1 (`0.153–0.178 ms` IQM `1440p`) showed `x_noop` `-19.35%` / `-19.43%`, `x_depth_only` `-0.14%` / `-0.07%`, and `x_no_noise` `+0.06%` / `-0.01%` (`~81%` TBDR pass/blend overhead).

2. **`pass.ts` Guard Hygiene & Regression Unit Tests (`7` code/test files):**
   - `packages/render/src/models/pass.ts` & `pass.test.ts`: added `createRenderPipeline` synchronous fallback in `init()` matching `#ensureSpec`; guarded `encode()` (`!preparedAlready && !canCoalesce && !canStandalone`) ahead of `#prepare(ctx)` (requiring `shared.encoder` for coalescing and `typeof ctx.encoder.beginRenderPass === 'function'` for standalone).
   - `packages/render/src/sun-shafts/pass.test.ts`: added regression test alongside `#4545` verifying pre-`writeBuffer`/`createBindGroup` skip without a render pass encoder and standalone fallback when `sharedColorPass` omits `.encoder`.
   - `packages/render/src/water-caustics/pass.ts` & `pass.test.ts`: moved `!this.#layout` check into the entry guard ahead of `queue.writeBuffer` and `createBindGroup` (preserving `#4480` sync `createRenderPipeline` fallback, `f16 -> f32` compile fallback, `sharedColorPass.encoder` guard, and 0-byte upload dedup), and added sync fallback + pre-`writeBuffer` regression coverage.
   - `packages/render/src/shore-glow/pass.ts` & `pass.test.ts`: resolved `shared`, `sharedPipe`, `canCoalesce`, and `canStandalone` (`!layout || (!canCoalesce && !canStandalone)`) ahead of `packShoreGlowUniforms`, `queue.writeBuffer`, and `createBindGroup`.

## Metal 3 Measurements (`apple` `metal-3`, `hasF16: true`, `hasTs: true`)

### `models` (`28` instances, `3` draws)

| Scenario | Variant | `aIqm` (ms) | `bIqm` (ms) | `pairMedPct` | `vsLive` `<=1e-3` | `vsF32` `<=1e-3` | Source |
| :--- | :--- | ---: | ---: | ---: | :--- | :--- | :--- |
| `2560x1440_close` | `self` (`A_dup`) | 2.52596 | 2.57773 | -0.06% | — | — | R1 |
| `2560x1440_close` | `x_no_shadow` | 2.42149 | 2.41682 | -0.38% | — | — | R1 |
| `2560x1440_close` | `x_no_ambient` | 2.43437 | 2.43420 | +0.06% | — | — | R1 |
| `2560x1440_close` | `x_no_ibl` | 2.53257 | 2.54875 | -0.94% | — | — | R1 |
| `2560x1440_close` | `x_no_spec` | 2.43701 | 2.44494 | -0.14% | — | — | R1 |
| `2560x1440_close` | `c_shadow_first` | 2.60007 | 2.62886 | -0.03% | 100% (`0` diffs) | 100% (`maxAbs 0.000732`) | R1 |
| `2560x1440_close` | `c_lit_f16` | 2.54845 | 2.61799 | +0.11% | 100% (`maxAbs 0.000488`) | 100% (`maxAbs 0.000732`) | R1 |
| `2560x1440_close` | `self` (`A_dup`) | 2.45559 | 2.46913 | -0.23% | — | — | R2 |
| `2560x1440_close` | `x_noop` | 1.48937 | 1.02751 | -31.62% | — | — | R2 |
| `2560x1440_close` | `x_no_mat` | 2.01990 | 1.48473 | -27.41% | — | — | R2 |
| `2560x1440_close` | `c_mat_f16` | 2.51101 | 2.54586 | -0.13% | 100% (`maxAbs 0.000732`) | 100% (`maxAbs 0.000732`) | R2 |
| `1920x1080_close` | `self` (`A_dup`) | 1.42047 | 1.40748 | +0.06% | — | — | R2 |
| `1920x1080_close` | `x_noop` | 0.85242 | 0.59375 | -30.50% | — | — | R2 |
| `1920x1080_close` | `x_no_mat` | 0.91076 | 0.66538 | -27.23% | — | — | R2 |
| `1920x1080_close` | `c_mat_f16` | 1.41165 | 1.41517 | +0.24% | 100% (`maxAbs 0.000610`) | 100% (`maxAbs 0.000610`) | R2 |
| `2560x1440_close` | `self` (`A_dup`) | 2.51861 | 2.56553 | +0.21% | — | — | R3 |
| `2560x1440_close` | `x_no_micro` | 2.42435 | 2.42355 | 0.00% | — | — | R3 |
| `2560x1440_close` | `x_no_wear` | 2.34902 | 2.30579 | -1.67% | — | — | R3 |
| `2560x1440_close` | `x_no_stain` | 2.39205 | 2.29740 | -6.30% | — | — | R3 |
| `2560x1440_close` | `x_no_rust` | 2.43915 | 2.41594 | -5.36% | — | — | R3 |
| `2560x1440_close` | `x_no_dust` | 2.33545 | 2.29266 | -1.61% | — | — | R3 |
| `2560x1440_close` | `c_noise_hoist` | 2.45909 | 2.48390 | -0.22% | 100% (`maxAbs 0.000122`) | 100% (`maxAbs 0.000732`) | R3 |
| `2560x1440_close` | `c_fbm_loop` | 2.57011 | 2.62258 | +0.44% | 100% (`0` diffs) | 100% (`maxAbs 0.000732`) | R3 |
| `2560x1440_close` | `c_hoist_loop` | 2.65765 | 2.72566 | +0.59% | 100% (`maxAbs 0.000122`) | 100% (`maxAbs 0.000732`) | R3 |
| `1920x1080_close` | `c_noise_hoist` | 1.39523 | 1.39853 | +0.08% | 100% (`maxAbs 0.000183`) | 100% (`maxAbs 0.000610`) | R3 |
| `1920x1080_close` | `c_fbm_loop` | 1.54616 | 1.54601 | +0.91% | 100% (`0` diffs) | 100% (`maxAbs 0.000610`) | R3 |
| `1920x1080_close` | `c_hoist_loop` | 2.09457 | 2.13307 | +0.58% | 100% (`maxAbs 0.000183`) | 100% (`maxAbs 0.000610`) | R3 |

*(Note: R1 `m_c_mat_f16` hit a harness slice parse error on `:787`; fixed in R2 by scoping replacements to `modelSurfaceCore`, yielding `errors: []` across R2 and R3.)*

### `sun-shafts`, `water-caustics`, `shore-glow` (`errors: []` in R1/R2)

| Pass | Scenario | Variant | `aIqm` (ms) | `bIqm` (ms) | `pairMedPct` | `vsLive` `<=1e-3` | Source |
| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |
| `sun-shafts` | `1440_dawn_center` (`inBounds=true`) | `self` (`A_dup`) | 0.80107 | 0.80565 | -0.01% | — | R1 |
| `sun-shafts` | `1440_dawn_center` | `x_noop` | 0.54926 | 0.43083 | -22.32% | — | R1 |
| `sun-shafts` | `1440_dawn_center` | `x_no_fg` | 0.79529 | 0.79035 | -0.38% | — | R1 |
| `sun-shafts` | `1440_dawn_center` | `c_step_inc` | 0.79813 | 0.79785 | -0.04% | 100% (`0` diffs) | R1 |
| `sun-shafts` | `1440_dawn_center` | `x_no_depth` | 0.54224 | 0.40960 | -24.52% | — | R2 |
| `sun-shafts` | `1440_dusk_edge` (`inBounds=false`) | `self` (`A_dup`) | 0.79422 | 0.79411 | +0.01% | — | R1 |
| `sun-shafts` | `1440_dusk_edge` | `x_noop` | 0.54086 | 0.41857 | -23.08% | — | R1 |
| `sun-shafts` | `1440_dusk_edge` | `x_no_fg` | 0.78838 | 0.78566 | -0.38% | — | R1 |
| `sun-shafts` | `1440_dusk_edge` | `c_step_inc` | 0.79337 | 0.79513 | +0.02% | 99.999973% | R1 |
| `sun-shafts` | `1080_dawn_center` | `self` (`A_dup`) | 0.37303 | 0.37353 | +0.05% | — | R1 |
| `sun-shafts` | `1080_dawn_center` | `x_noop` | 0.26354 | 0.21243 | -20.36% | — | R1 |
| `sun-shafts` | `1080_dawn_center` | `x_no_fg` | 0.37061 | 0.36928 | -0.34% | — | R1 |
| `sun-shafts` | `1080_dawn_center` | `c_step_inc` | 0.37384 | 0.37320 | +0.03% | 100% (`0` diffs) | R1 |
| `water-caustics` | `2560x1440` (`128` patches) | `self` (`A_dup`) | 0.34912 | 0.34880 | +0.17% | — | R1 |
| `water-caustics` | `2560x1440` | `x_noop` | 0.23643 | 0.17854 | -23.61% | — | R1 |
| `water-caustics` | `2560x1440` | `x_no_trig` | 0.32542 | 0.31336 | -3.45% | — | R1 |
| `water-caustics` | `2560x1440` | `c_hoist_disp` | 0.39114 | 0.41127 | +3.88% | 100% | R1 |
| `water-caustics` | `1920x1080` (`128` patches) | `self` (`A_dup`) | 0.20002 | 0.20017 | -0.09% | — | R1 |
| `water-caustics` | `1920x1080` | `x_noop` | 0.13558 | 0.10126 | -24.33% | — | R1 |
| `water-caustics` | `1920x1080` | `x_no_trig` | 0.18673 | 0.17911 | -3.93% | — | R1 |
| `water-caustics` | `1920x1080` | `c_hoist_disp` | 0.24501 | 0.24413 | +3.36% | 100% | R1 |
| `shore-glow` | `1440_close_coast` | `self` (`A_dup`) | 0.15270 | 0.15640 | +0.03% | — | R1 |
| `shore-glow` | `1440_close_coast` | `x_noop` | 0.13703 | 0.11247 | -19.35% | — | R1 |
| `shore-glow` | `1440_close_coast` | `x_depth_only` | 0.32094 | 0.28577 | -0.14% | — | R1 |
| `shore-glow` | `1440_close_coast` | `x_no_noise` | 0.26101 | 0.28028 | +0.06% | — | R1 |
| `shore-glow` | `1440_coast_mixed` | `self` (`A_dup`) | 0.17807 | 0.17972 | -0.02% | — | R1 |
| `shore-glow` | `1440_coast_mixed` | `x_noop` | 0.11865 | 0.09589 | -19.43% | — | R1 |
| `shore-glow` | `1440_coast_mixed` | `x_depth_only` | 0.15096 | 0.15766 | -0.07% | — | R1 |
| `shore-glow` | `1440_coast_mixed` | `x_no_noise` | 0.14640 | 0.14462 | -0.01% | — | R1 |

## Verification

- **Sequential Apple Metal 3 Chromium (`--project chromium-isolated --no-file-parallelism`, `f16=true, sw=false`, `6/6` files, `20/20` tests PASS):**
  - `src/models/pass.browser.test.ts`: `12/12` PASS (`1.60s`; `1080p p50=0.7487 ms`, `1440p p50=1.1818 ms`)
  - `src/models/material/material.browser.test.ts`: `3/3` PASS (`880ms`)
  - `src/sun-shafts/pass.browser.test.ts`: `1/1` PASS (`2.21s`; `1080p warm CPU=0.060 ms`)
  - `src/water-caustics/pass.browser.test.ts`: `1/1` PASS (`1.37s`; `1080p warm CPU=0.080 ms`, `f16=true, sw=false`)
  - `src/shore-glow/pass.browser.test.ts`: `2/2` PASS (`2.24s`; `1080p frameMs=0.830 ms`, `f16=true, sw=false`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`894ms`)
- **Off-GPU Checks:** verified on final commit (`biome check`, `tsc`, targeted & full `@arcward/render` node `vitest`, `tools/check`, `@arcward/tool-check`, `@arcward/web` Vite build).
