# 2026-12-09 — Phase-4 Real Apple Metal 3 X-Ray & Optimization (`SkyRidersPass` + Pareto Audit of `WindRibbons`, `GeothermalPlumes`, `CanyonSwifts`)

- **Tool / Model:** Antigravity (`gemini-4-neon-high`), role `player-controller`
- **Issue Refs:** `Refs #736, #2280`
- **Branch:** `antigravity/perf-736-render-sky-riders-metal3` (off `origin/main` `2754c802`)
- **Hardware:** Apple Silicon GPU (`vendor: apple`, `architecture: metal-3`, `shader-f16: true`, `timestamp-query: true`, `gpuErrors: []`)

## Summary

Ran serialized, clock-locked interleaved `[A, B, B, A]` GPU timestamp ABBA benchmarks (`16` repeats after `3` warmups, `2560x1440` and `1920x1080`, both `live_f16` and `fallback_f32`) plus `256x256` `rgba16float` pixel parity checks (`>= 99.99% <= 1e-3`, `0` NaNs) across 4 disjoint render passes:

1. **`SkyRidersPass` (`packages/render/src/sky-riders/`) — KEPT (`-17.43%`..`-17.67%` `f16`, `-13.80%`..`-15.07%` `f32` @ `100.0000%` BIT-EXACT `maxAbsDiff = 0`):**
   - **Key Dawn/Tint + Metal 3 Hardware Discovery:** `SkyRidersPass` renders opaque 3D craft (`depthWriteEnabled: true`, `depthCompare: 'greater'`) but previously ran an unconditional IGN screen-door `discard;` inside `fsSkyRider` for outer-20% fading craft (`distFade < 0.995`), disabling Apple Metal 3 hardware Early-Z for all craft. Testing `override SR_ALLOW_DITHER = false` with `if (SR_ALLOW_DITHER) { discard; }` only recovered `-2.74%` (`1440p f16`) / `-1.37%` (`1440p f32`) because Dawn/Tint still suppresses Early-Z when `discard;` exists in the entry point's AST.
   - **Fix:** Extracted `srShadeSurface(in: VOut) -> vec4<f32>` in `sky-riders.wgsl` and exposed two separate fragment entry points in the same `GPUShaderModule`: `fsSkyRiderOpaque` (**zero `discard;` in its AST**, unlocking full Metal 3 hardware Early-Z) and `fsSkyRider` (exact IGN screen-door dither for outer-20% fading craft).
   - In `sky-riders/pass.ts`, compiled `#opaquePipeline` (`fsSkyRiderOpaque`) and `#ditherPipeline` (`fsSkyRider`) sequentially (preserving `#initToken` preemption), partitioned `this.#scratch.instances` in-place with zero heap allocations (`partitionOpaqueSkyRidersInPlace`, `distFade >= 0.995` ahead of `< 0.995`), and dispatched the opaque batch on `#opaquePipeline` (`1` draw when all craft are opaque; `2` draws when mixed, still `-17.67%` / `-16.19%` faster on 80/20 mixed frames!).
   - Hygiene: upgraded standalone `beginRenderPass` in `sky-riders/pass.ts` to 5-arg `applySharedColorViewport(..., hifiCtx?.targets?.internalWidth, hifiCtx?.targets?.internalHeight, ctx.width, ctx.height)` inside nested `try/finally`, added `!ctx?.view || !ctx.frameUniforms` and standalone view/encoder guards, scrubbed external IP comments in `sky-riders.wgsl` and `pass.ts`, and left `placement.ts` & `mesh.ts` untouched.
2. **`WindRibbonsPass` (`packages/render/src/wind-ribbons/`) — PARETO-OPTIMAL (`0` churn, untouched):**
   - Hoisting lighting (`litColor`), `alphaGain`, and `phaseOff` into `@vertex` plus replacing 3x `cylinderCamRelPos` with 1x `cylinderCamRelPos` + rotated tangent delta (`WR5_f32color`) measured only `-4.43%` (`1440p f16`) / `-4.55%` (`1080p f16`, `< 5%` threshold, parity `99.56%` vs `f16` baseline varyings). Analytical tangent derivative (`WR4`) drifted to `85.37%` parity on curved ribbons. Left untouched (`0` churn).
3. **`GeothermalPlumesPass` (`packages/render/src/geothermal-plumes/`) — PARETO-OPTIMAL (`0` churn, untouched):**
   - `X_noop` ALU ceiling is `14.55%` (`1440p f16`) / `16.82%` (`1080p f16`); flat-varying + `f16` + Remez candidates (`GP1..GP3`) measured `-1.26%..+4.82%` (removing `discard;` regressed `+1.34%..+4.82%`). Left untouched (`0` churn).
4. **`CanyonSwiftsPass` (`packages/render/src/canyon-swifts/`) — PARETO-OPTIMAL (`0` churn, untouched):**
   - `X_noop` ALU ceiling is `23.55%` (`0.128 ms` baseline); hoisting all per-instance plumage/lighting into `@vertex` + full `swf16` FS (`CSW1_hoist_f16`) only achieved `-3.87%` (`1440p f16`, parity `98.82%`) / `-2.05%` (`1080p f16`) and `-1.22%` / `-0.64%` (`f32` @ `100%`). Left untouched (`0` churn, `placement.ts` untouched).

## Real Apple Metal 3 X-Ray & Interleaved ABBA Measurements

### Round 1 (`ablate-scgw-r1.mjs`, `apple metal-3`, `hasF16: true`, `gpuErrors: []`)

| Pass | Mode | Variant | 1440p Base -> Cand (Delta) | 1080p Base -> Cand (Delta) | `rgba16float` `<= 1e-3` | Max Diff | NaNs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `SkyRiders` | `f16` | `X_noop` | `0.0506 -> 0.0422 ms` (`-16.73%`) | `0.0369 -> 0.0309 ms` (`-16.19%`) | — | — | 0 |
| `SkyRiders` | `f16` | `SR1_f16_dither` | `0.0727 -> 0.0722 ms` (`-0.73%`) | `0.0494 -> 0.0493 ms` (`-0.23%`) | `100.0000%` | `9.77e-4` | 0 |
| `SkyRiders` | `f16` | `SR2_f16_nodisc_earlyz` | `0.0560 -> 0.0466 ms` (`-16.70%`) | `0.0397 -> 0.0334 ms` (`-15.83%`) | `100.0000%` | `9.77e-4` | 0 |
| `SkyRiders` | `f32` | `SR2_f16_nodisc_earlyz` | `0.0577 -> 0.0484 ms` (`-16.01%`) | `0.0396 -> 0.0338 ms` (`-14.58%`) | `100.0000%` | `0` | 0 |
| `WindRibbons` | `f16` | `X_noop` | `0.3046 -> 0.2518 ms` (`-17.31%`) | `0.1344 -> 0.1105 ms` (`-17.76%`) | — | — | 0 |
| `WindRibbons` | `f16` | `WR1_vs_fs_hoist_f16` | `0.2747 -> 0.2544 ms` (`-7.40%`) | `0.1598 -> 0.1485 ms` (`-7.06%`) | `99.2340%` | `3.75e-3` | 0 |
| `WindRibbons` | `f32` | `WR1_vs_fs_hoist_f16` | `0.2870 -> 0.2731 ms` (`-4.84%`) | `0.1673 -> 0.1586 ms` (`-5.24%`) | `99.9989%` | `2.93e-3` | 0 |
| `GeothermalPlumes` | `f16` | `X_noop` | `0.1121 -> 0.0958 ms` (`-14.55%`) | `0.0631 -> 0.0525 ms` (`-16.82%`) | — | — | 0 |
| `GeothermalPlumes` | `f16` | `GP2_flat_f16_remez_disc` | `0.1469 -> 0.1456 ms` (`-0.88%`) | `0.0842 -> 0.0832 ms` (`-1.26%`) | `99.9886%` | `3.83e-3` | 0 |
| `CanyonSwifts` | `f16` | `X_noop` | `0.0936 -> 0.0716 ms` (`-23.55%`) | `0.0540 -> 0.0423 ms` (`-21.63%`) | — | — | 0 |
| `CanyonSwifts` | `f16` | `CSW1_hoist_f16` | `0.1276 -> 0.1227 ms` (`-3.87%`) | `0.0734 -> 0.0719 ms` (`-2.05%`) | `98.8243%` | `1.76e-2` | 0 |
| `CanyonSwifts` | `f32` | `CSW1_hoist_f16` | `0.1332 -> 0.1316 ms` (`-1.22%`) | `0.0785 -> 0.0780 ms` (`-0.64%`) | `100.0000%` | `1.53e-5` | 0 |

### Round 2 & Round 3 (`ablate-scgw-r2.mjs` & `ablate-scgw-r3.mjs`, `apple metal-3`, `hasF16: true`, `gpuErrors: []`)

| Pass | Mode | Variant | 1440p Base -> Cand (Delta) | 1080p Base -> Cand (Delta) | `rgba16float` `<= 1e-3` | Max Diff | NaNs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `SkyRiders` (R2) | `f16` | `override SR_ALLOW_DITHER=0` (dead `discard;` in AST) | `0.0993 -> 0.0966 ms` (`-2.74%`) | `0.0624 -> 0.0614 ms` (`-1.66%`) | `100.0000%` | `0` | 0 |
| **`SkyRiders` (R3)** | **`f16`** | **`fsSkyRiderOpaque` (100% opaque, SHIPPED)** | **`0.0817 -> 0.0675 ms` (`-17.43%`)** | **`0.0545 -> 0.0451 ms` (`-17.34%`)** | **`100.0000%`** | **`0`** | **0** |
| **`SkyRiders` (R3)** | **`f16`** | **`fsSkyRiderOpaque` + `fsSkyRider` (80/20 split, SHIPPED)** | **`0.0927 -> 0.0763 ms` (`-17.67%`)** | **`0.0668 -> 0.0560 ms` (`-16.19%`)** | **`100.0000%`** | **`0`** | **0** |
| **`SkyRiders` (R3)** | **`f32`** | **`fsSkyRiderOpaque` (100% opaque, SHIPPED)** | **`0.0544 -> 0.0462 ms` (`-15.07%`)** | **`0.0359 -> 0.0310 ms` (`-13.77%`)** | **`100.0000%`** | **`0`** | **0** |
| **`SkyRiders` (R3)** | **`f32`** | **`fsSkyRiderOpaque` + `fsSkyRider` (80/20 split, SHIPPED)** | **`0.0557 -> 0.0480 ms` (`-13.80%`)** | **`0.0365 -> 0.0326 ms` (`-10.65%`)** | **`100.0000%`** | **`0`** | **0** |
| `WindRibbons` (R3) | `f16` | `WR5_f32color` | `0.3197 -> 0.3055 ms` (`-4.43%`) | `0.1663 -> 0.1587 ms` (`-4.55%`) | `99.5571%` | `3.75e-3` | 0 |
| `WindRibbons` (R3) | `f32` | `WR5_f32color` | `0.2875 -> 0.2727 ms` (`-5.12%`) | `0.1673 -> 0.1588 ms` (`-5.08%`) | `99.9989%` | `2.93e-3` | 0 |

## Verification

- `biome check` (`packages/render/src/sky-riders/{pass.ts,pass.test.ts,pass.browser.test.ts}`): PASS (`3/3`, `0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-riders/pass.test.ts`: PASS (`1/1` file, `5/5` tests; CPU pack `0.0526 ms`).
- Real Apple Metal 3 `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/sky-riders/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: PASS (`2/2` files, `4/4` tests in `1.46s`; `sky-riders` 1080p high `p50=0.0930 ms / p95=0.0941 ms`, `f16=true`, `sw=false`, `drawn=8`, `calls=2`).
- `node tools/check/src/cli.ts`: PASS (`17/17`).
- `pnpm --filter @arcward/web run build`: PASS.
- `#8544` IP audit across all changed files and log: `0` hits.
