# Session Log: Metal 3 Profiling, Shader Optimization & Pass Hygiene (`SkyRainbowPass`, `ValleyMistPass`, `NoctilucentPass`, `SeaTrafficPass`)

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`gemini-flash-next`, `@render-taa` worker)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-rainbow-valleymist-noctilucent-seatraffic-metal3`

## Summary

Profiled all four assigned passes on Apple Metal 3 using clock-locked balanced ABBA/BAAB harnesses (`24` pairs per config at `K=1` and `K=4`, `rgba16float` parity `>= 99.99% <= 1e-3`, `0` NaNs, `0` GPU validation errors, pure-`f32` fallback preserved). Applied shader changes strictly where verified wins exceeded `>= 5%`; left Pareto-optimal shaders untouched (`0` speculative `.wgsl` edits), and completed `pass.ts` safety/coalescing hygiene and unit/browser test coverage across all four packages.

1. **`SkyRainbowPass` (`packages/render/src/sky-rainbow/`) — Optimized (`-47.02%..-56.19%`)**
   - Switched full-screen triangle to a tight single-triangle sky cone (`3` vertices covering `[axisMin..axisMax]` bounds from `srAxisBounds(fov, pitch, aspect)` plus safety margin via `SR_HW_DEPTH`), enabling hardware Early-Z sky rejection (`#readOnlyDepthPipeline` with `depthCompare: 'greater-equal'`, `depthReadOnly: true`, `z = 1e-6`, `SR_HW_DEPTH: 1`) while keeping the depthless pipeline as fallback.
   - Widened BGL binding `1` visibility to vertex | fragment (`0x3`) and hoisted invariant camera ray reconstruction (`rawDir`), `dimsMax`, and temporal shimmer `drift` to `@vertex` `vs`. Converted Gaussian attenuation to clamped `exp2(... * SR_LOG2E)` in `f32` (rejecting `srf16` inside `srGauss` exponents where parity dropped to `85.9355%`), while narrowing band colors and alpha compositing to `srf16` / `srvec3`.
   - `pass.ts` hygiene: sync `createRenderPipeline` fallback, `#roPassDesc` + `#depth` view cleanup, pre-`writeBuffer` standalone encoder guard (`!hasShared && typeof ctx.encoder.beginRenderPass !== 'function'`), single standalone `beginRenderPass(roDepthPipe ? this.#roPassDesc : this.#passDesc)` paired with 5-arg `applySharedColorViewport`, and nested `try/finally`.

2. **`ValleyMistPass` (`packages/render/src/valley-mist/`) — Optimized (`-47.80%..-52.11%`)**
   - Added hardware Early-Z sky rejection (`#readOnlyDepthPipeline` with `depthCompare: 'less'`, `depthReadOnly: true`, `z = 1e-6`, `VM_HW_DEPTH: 1`) alongside depthless fallback, widened bindings `0/1/2` visibility to `0x3`, and hoisted `unprojBase = frame.invViewProj * vec4(x, y, 0, 1)`, `validDims`, `dimsMax`, `exp(-h0 * invScaleH)`, `sampleFrac`, drift, golden tint, and ambient fill to `@vertex` `vs`.
   - Replaced `dist2 <= 4.0` with exact `dist2 <= 64.0` (`smoothstep(8.0, 52.0, distM) == 0`), switched exponentials to `exp2(... * VM_LOG2E)`, and narrowed `vmVnoise2`, `vmFbm2`, `vmHgPhase`, and lighting composite math to `vmf16` / `vmvec2` / `vmvec3` via `buildValleyMistShaderWgsl(useF16)` while preserving pure-`f32` `VALLEY_MIST_SHADER_WGSL`.
   - `pass.ts` & test hygiene: sync `createRenderPipeline` fallback, `try/catch` uniform allocation cleanup, pre-`view.h` null `ctx` guard, pre-`writeBuffer` standalone guard, single standalone `beginRenderPass` with 5-arg `applySharedColorViewport` + nested `try/finally` clearing `#depthAttachment.view`, preserved `lastEncodeCpuMs` (tested by `pass.browser.test.ts` and `tools/check` allowlist), and settled `terrainPass.waitForPendingPipelines()` after the priming frame in `pass.browser.test.ts` (`#3014`) to eliminate mid-test specialized pipeline swap drift (`1/255`).

3. **`NoctilucentPass` (`packages/render/src/noctilucent/`) — WGSL Untouched (Pareto / bandwidth-bound); `pass.ts` hygiene**
   - Balanced R2 & R3 probes showed `trivFS` / band-cull / `f16` variants within `-0.03%..+0.04%` paired median at `K=1` (`1.66–2.87 ms` TBDR pass cost; `K=4` `-0.02%..-1.42%` paired, and `optA_band_f16` / `optB_f16_waves` failed `99.99%` parity at `99.9888%` / `99.9829%`). Left `noctilucent.wgsl` untouched (`0` speculative edits).
   - `pass.ts` hygiene: sync `createRenderPipeline` fallback, `hasReadOnlyDepth` coalescing support, pre-`writeBuffer` `!hasShared && !beginRenderPass` guard, and 5-arg `applySharedColorViewport` on both shared and standalone paths.

4. **`SeaTrafficPass` (`packages/render/src/sea-traffic/`) — WGSL Untouched (`14–19 us` Pareto); `pass.ts` hygiene**
   - R2 on `16` vessels measured `0.0147–0.0195 ms` per draw; `optA_f16_fs` measured `-0.48%..+9.43%` (`medPct`), well below `>= 5%` with `occ` regression (`16` instances already ALU-light). Left `sea-traffic.wgsl` untouched (`0` speculative edits).
   - `pass.ts` hygiene: pre-`view` null `ctx` guard, `shared?.hasDepth` / `beginRenderPass` pre-`writeBuffer` guard, and 5-arg `applySharedColorViewport` on both coalesced and standalone render passes.

## Apple Metal 3 Hardware Measurements (`hasF16: true`, `hasTs: true`, `gpuErrors: []`)

| Pass / Variant | Config | Baseline -> Opt (ms) | `medPct` | `pairedMedPct` | `wins/24` | `<= 1e-3` Parity (`gt1e3`, `maxAbs`, `nans`) |
| --- | --- | --- | --- | --- | --- | --- |
| `sky-rainbow` `optC_hw_cone3` (R3) | `k1_1440p_open` | `0.3513 -> 0.1861` | `-47.02%` | `-47.13%` | `24/24` | `100%` (`0`, `0.00037`, `0`) |
| `sky-rainbow` `optC_hw_cone3` (R3) | `k1_1440p_occ` | `0.2144 -> 0.1005` | `-53.12%` | `-48.07%` | `24/24` | `occLitPx=176214` |
| `sky-rainbow` `optC_hw_cone3` (R3) | `k4_1440p_open` | `0.3549 -> 0.1621` | `-54.32%` | `-48.53%` | `24/24` | `—` |
| `sky-rainbow` `optC_hw_cone3` (R3) | `k4_1440p_occ` | `0.1468 -> 0.0643` | `-56.19%` | `-53.94%` | `24/24` | `—` |
| `sky-rainbow` `optC_pure_f32` (R2) | `k1_1440p_open/occ` | `0.3566/0.1929 -> 0.1881/0.0997` | `-47.26% / -48.33%` | `-47.31% / -48.50%` | `24/24` | `100%` (`0`, `0.00024`, `0`) |
| `valley-mist` `optC_hw_unproj_f16` (R2) | `k1_1440p_open` | `0.2928 -> 0.1509` | `-48.48%` | `-48.57%` | `24/24` | `100%` (`0`, `0.00037`, `0`) |
| `valley-mist` `optC_hw_unproj_f16` (R2) | `k1_1440p_occ` | `0.2226 -> 0.1162` | `-47.80%` | `-47.84%` | `24/24` | `occLitPx=518400` |
| `valley-mist` `optC_hw_unproj_f16` (R2) | `k1_1080p_open` | `0.1658 -> 0.0855` | `-48.44%` | `-48.56%` | `24/24` | `—` |
| `valley-mist` `optC_hw_unproj_f16` (R2) | `k1_1080p_occ` | `0.1264 -> 0.0655` | `-48.17%` | `-47.78%` | `24/24` | `—` |
| `valley-mist` `optC_hw_unproj_f16` (R2) | `k4` (`open/occ`) | `0.2459..0.0982 -> 0.1208..0.0472` | `-50.54%..-52.11%` | `-50.60%..-52.32%` | `24/24` | `—` |
| `valley-mist` `optC_pure_f32` (R2) | `k1/k4` all `8` | `—` | `-47.44%..-51.30%` | `-47.18%..-51.36%` | `24/24` | `100%` (`0`, `0.00012`, `0`) |
| `noctilucent` `optA_pure_f32` (R3) | `k1_1440p_open/occ` | `2.2497/2.8569 -> 2.2420/2.8718` | `-0.34% / +0.52%` | `-0.02% / +0.03%` | `13, 10/24` | `99.9999%` (`2`, `0.00179`, `0`) |
| `sea-traffic` `optA_f16_fs` (R2) | `k1_1440p_open/occ` | `0.0175/0.0172 -> 0.0174/0.0189` | `-0.48% / +9.43%` | `-2.17% / +1.05%` | `13, 11/24` | `100%` (`0`, `0.00098`, `0`) |

Live-worktree shader check (`verify-w57-live.mjs`) against original `050528fab` WGSL passed on both SwiftShader (`hasF16: false`) and Apple Metal 3 (`hasF16: true`): `sky-rainbow` (`f32 100% / 0.00024 / 0`, `f16 100% / 0.00037 / 0`), `valley-mist` (`f32 100% / 0.00012 / 0`, `f16 100% / 0.00037 / 0`), `gpuErrors: []`.

Isolated Chromium WebGPU browser tests (`CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism` per file, Apple Metal 3):
- `src/valley-mist/pass.browser.test.ts`: `2/2` PASS (`valleyDelta=8.80`, `peakDelta=0.00`, `skyDelta=0.00`, `cpuP50=0.005 ms`)
- `src/sky-rainbow/pass.browser.test.ts`: `1/1` PASS (`warm frame CPU=0.040 ms`, `f16=true`, `sw=false`)
- `src/noctilucent/pass.browser.test.ts`: `1/1` PASS (`warm frame CPU=0.070 ms`, `intensity=0.86`, `RGB=(577674,1104673,1451858)`)
- `src/sea-traffic/pass.browser.test.ts`: `3/3` PASS (`p50=0.1017 ms`, `p95=0.1030 ms`, `f16=true`, `sw=false`, `drawn=16`, `calls=1`)
- `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`42 ms`)

## Post-Log Verification Scope

- `pnpm biome check --vcs-enabled=false` on modified `.ts`/`.md` files
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node` (4 targeted dirs + full `@arcward/render` node suite)
- `node --experimental-strip-types tools/check/src/cli.ts`
- `pnpm --filter @arcward/tool-check test`
- `pnpm --filter @arcward/web build`
