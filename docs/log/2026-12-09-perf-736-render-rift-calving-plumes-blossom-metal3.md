# Session Log: Metal 3 Profiling, Shader Optimization & Pass Hygiene (`GalacticRiftPass`, `GlacierCalvingPass`, `GeothermalPlumesPass`, `BlossomDriftPass`)

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`gemini-flash-next`, `@render-taa` worker)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-rift-calving-plumes-blossom-metal3`

## Summary

Profiled all four assigned passes on Apple Metal 3 (`hasF16: true`, `hasTs: true`, `gpuErrors: []`) using clock-locked balanced ABBA/BAAB harnesses (`24` pairs per config at `K=1` and `K=4`, `rgba16float` parity `>= 99.99% <= 1e-3`, `0` NaNs, pure-`f32` fallback preserved). Applied shader changes strictly to `GalacticRiftPass` where verified wins were `-30%..-51.6%`; left empirically Pareto-optimal shaders in `glacier-calving.wgsl`, `geothermal-plumes.wgsl`, and `blossom-drift.wgsl` untouched (`0` speculative `.wgsl` edits), and completed `pass.ts` safety/viewport hygiene and unit tests across all four passes.

1. **`GalacticRiftPass` (`packages/render/src/galactic-rift/`) — Optimized (`-30.00%..-51.55%`, `23–24/24` wins)**
   - Switched full-screen triangle to a `6`-vertex oriented screen-space galactic-band quad (`|galLat| <= 0.3405 * maxRayLen`) clipped against the open-ring horizon (`ray.z >= -0.0205 * maxRayLen` when `!isOptionB`), rejecting off-band / sub-horizon pixels in `vs_main` (`pos = vec4(2, 2, 2, 1)`).
   - Added `override GR_HW_DEPTH: bool = false` + explicit `#readOnlyDepthPipeline` (`depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, `z = 1e-6`, `constants: { GR_HW_DEPTH: 1 }`) alongside depthless fallback, widened depth binding `2` visibility to vertex | fragment, hoisted `rawRay`, `dimsMax`, `validDims` (`dims.x > 0 && dims.y > 0`), horizon extinction ceiling, and `cos/sin(seedPhase)` invariants to VS.
   - Added early unnormalized `latUn^2 > 0.1156 * r2` and horizon rejects before `inverseSqrt`, computed `(cLon, sLon)` + double/quad/quint-angle `c2/s2/c5/s5` and core `dCore` without `cos`/`sin`/`galLon = atan2`, switched exponentials to `exp2(... * GR_LOG2E)`, and narrowed value noise fractional interpolation (`grValueNoise`/`grFbm`) + color blends to `gr_f` / `gr_vec2` / `gr_vec3` (`f16` on `shader-f16`, pure-`f32` `GALACTIC_RIFT_SHADER_WGSL` preserved).
   - `pass.ts` & `pass.test.ts`: sync `createRenderPipeline` fallback via `createPipeline`, explicit `#roPassDesc` + `#depthAttachment` cleanup, pre-`writeBuffer` standalone `beginRenderPass` guard, `draw(6, 1)` assertions, and new static + runtime guard tests.

2. **`GlacierCalvingPass` (`packages/render/src/glacier-calving/`) — WGSL Untouched (Pareto ROP/blend-bound); `pass.ts` hygiene**
   - Metal 3 R1 & R2 showed replacing `discard;`, hoisting lighting/waves to VS, branching `v < 0.52`, and degree-7 sine polynomials stayed within `-1.69%..+9.97%` `medPct` / `-0.01%..-1.83%` `pairedMedPct` (fixed-function blending bottleneck at 96 plumes). Left `glacier-calving.wgsl` untouched (`0` edits).
   - `pass.ts` & `pass.test.ts`: pre-`writeBuffer` standalone `beginRenderPass` guard, `#colorAttachment.view`/`#depthAttachment.view` clearing in `#destroyResources()`, and sync `createRenderPipeline` fallback + pre-`writeBuffer` test coverage.

3. **`GeothermalPlumesPass` (`packages/render/src/geothermal-plumes/`) — WGSL Untouched (Pareto); `pass.ts` hygiene**
   - Metal 3 R1 on `160` puffs measured `21–33 us` at `K=1` and `-0.08%..+0.15%` paired median at `K=4` (`0.20–0.30 ms`), while chamfered octagon triangulation dropped parity to `99.9732%` (`< 99.99%`). Left `geothermal-plumes.wgsl` untouched (`0` edits).
   - `pass.ts` & `pass.test.ts`: replaced `GPUShaderStage`/`GPUBufferUsage` globals with numeric WebGPU bitflags, guarded `this.#ring ?? ctx?.ring` + `!ctx?.view` + `!coalesced && typeof ctx.encoder.beginRenderPass !== 'function'` before `writeBuffer`, unified both coalesced and standalone render passes onto 5-arg `applySharedColorViewport`, and added Node unit tests.

4. **`BlossomDriftPass` (`packages/render/src/blossom-drift/`) — WGSL Untouched (`4.6 us` Pareto); `pass.ts` hygiene**
   - Metal 3 R1 on `176` petals/leaves measured `12.7–14.7 us` (`K=1`) and `4.1–4.7 us` per draw (`K=4`) with `-1.56%..+1.80%` paired median (`< 5%`). Left `blossom-drift.wgsl` untouched (`0` edits).
   - `pass.ts` & `pass.test.ts`: guarded `this.#ring ?? ctx?.ring` + `!ctx?.view` + `!coalesced && typeof ctx.encoder.beginRenderPass !== 'function'` before `writeBuffer`, applied 5-arg `applySharedColorViewport` on standalone fallback as well as coalesced passes, and added Node unit tests.

## Apple Metal 3 Hardware Verification (`hasF16: true`, `hasTs: true`, `gpuErrors: []`)

Live-worktree `verify-w63-live.mjs` (`GALACTIC_RIFT_SHADER_WGSL` / `GALACTIC_RIFT_SHADER_F16_WGSL` vs `origin/main`):

| Config / Case | Baseline -> Opt (ms) | `medPct` | `pairedMedPct` | `wins/24` | `<= 1e-3` Parity (`gt1e3`, `maxAbs`, `nans`) |
| --- | --- | --- | --- | --- | --- |
| `open_band_008` `1440p_open` (`f16`) | `0.7093 -> 0.4965` | `-30.00%` | `-35.15%` | `23/24` | `100%` (`0`, `0.00037`, `0`) |
| `open_band_008` `1440p_occ` (`f16`) | `0.6285 -> 0.3045` | `-51.55%` | `-35.07%` | `23/24` | `—` |
| `open_band_008` `1080p_open` (`f16`) | `0.4071 -> 0.2042` | `-49.85%` | `-34.25%` | `23/24` | `—` |
| `open_band_008` `1080p_occ` (`f16`) | `0.3621 -> 0.1833` | `-49.37%` | `-34.08%` | `23/24` | `—` |
| `open_band_008` (`f32`) | `—` | `—` | `—` | `—` | `100%` (`0`, `0.00012`, `0`) |
| `open_sky_045` (`f16` / `f32`) | `—` | `—` | `—` | `—` | `100%` (`0`, `0.00037` / `0.00012`, `0`) |
| `option_b_045` (`f16` / `f32`) | `—` | `—` | `—` | `—` | `100%` (`0`, `0.00024` / `0.00012`, `0`) |

R1/R2 reference benchmarks on Apple Metal 3 (`gpuErrors: []`):
- `galactic-rift` R1 (`optC_cone6`, `0.45` pitch): `-43.66%` (`1440p_open`), `-42.59%` (`occ`), `-48.10%` (`1080p_open`), `-43.92%` (`1080p_occ`), `-34.23%` / `-43.74%` (`K=4`), `22–24/24` wins, `100%` parity (`maxAbs=0.00012`). R2 `optE_f16_noise`: `-35.21%..-37.52%`, `24/24` wins across all 6 configs (`K=1, K=4`), `100%` parity (`maxAbs=0.00037`).
- `glacier-calving` R2 (`optC_tight_f16`): `medPct -0.15%..+9.97%` (`pairedMedPct -0.05%..-0.91%`, `K=1/K=4`) -> left untouched.
- `geothermal-plumes` R1: `0.0212–0.0334 ms` (`K=1`), `-0.08%..+0.15%` paired at `K=4` (`optB_f16`/`optA_nodisc`) -> left untouched.
- `blossom-drift` R1: `0.0127–0.0147 ms` (`K=1`), `0.0041–0.0047 ms` (`K=4`), `-1.56%..+1.80%` paired -> left untouched.

Sequential `chromium-isolated --no-file-parallelism` browser tests on Apple Metal 3:
- `src/galactic-rift/pass.browser.test.ts`: `2/2` PASS (`raw=0.0900 ms`, `norm=0.0900 ms`, `f16=true`, `software=false`)
- `src/glacier-calving/pass.browser.test.ts`: `2/2` PASS (`p50=0.1792 ms`, `p95=0.1856 ms`, `drawn=15`, `f16=true`, `sw=false`)
- `src/geothermal-plumes/pass.browser.test.ts`: `3/3` PASS (`p50=0.0999 ms`, `p95=0.1475 ms`, `drawn=35`, `f16=true`, `sw=false`)
- `src/blossom-drift/pass.browser.test.ts`: `3/3` PASS (`p50=0.1036 ms`, `p95=0.1045 ms`, `drawn=179`, `f16=true`, `sw=false`)
- `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`49 ms`)

## Post-Log Verification Scope

- `pnpm biome check --vcs-enabled=false` on touched `.ts` files
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node` (targeted 4 packages + full `@arcward/render` suite)
- `node --experimental-strip-types tools/check/src/cli.ts`
- `pnpm --filter @arcward/tool-check test`
- `pnpm --filter @arcward/web build`
