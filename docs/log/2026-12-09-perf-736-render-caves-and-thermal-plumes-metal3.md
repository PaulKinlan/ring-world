# Render Optimization Log — ThermalPlumesPass HW Depth Early-Z + GroundCover/Caves Metal 3 Ablations (2026-12-09)

- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm worker `render-taa`)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-caves-and-thermal-plumes-metal3`

## Summary

Profiled four render passes on real Apple Metal 3 WebGPU (`hasF16: true`, `hasTs: true`, `errs: []`) via serialized `[gpu-lock]` clock-locked ABBA benchmarks (`2560x1440` `high` and `1920x1080` `low`) and `rgba16float` parity readbacks (`>= 99.99% <= 1e-3`, `0` NaNs):

1. **`ThermalPlumesPass` (`packages/render/src/thermal-plumes/*`) — SHIPPED (`-18.89%..-50.68%` @ `100.0000%` parity):**
   - Added `override TP_HW_DEPTH: bool = false;` in `plumes.wgsl` and specialized `readOnlyDepthPipeline` inside `pass.ts` with `TP_HW_DEPTH: 1` and `depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'greater-equal' }` while keeping standalone `depthless` at `TP_HW_DEPTH: 0`. Eliminates per-pixel `textureDimensions(depthTex, 0)` / `textureLoad(depthTex, px, 0)` on coalesced `hasReadOnlyDepth` frames and enables Metal TBDR Early-Z rejection for occluded plumes without adding depth-load overhead to standalone passes.
   - Upgraded coalesced `applySharedColorViewport(...)` to the 5-arg signature (`internalWidth/Height`, fallback `ctx.width/ctx.height`), added 5-arg `applySharedColorViewport(...)` inside nested `try/finally` on the standalone `beginRenderPass` fallback, and gated `!ctx.colorView || !ctx.encoder` to the non-coalesced path cleanly. Works identically on both `shader-f16` adapters and pure-`f32` fallback adapters.
   - Measured Metal 3 single-submit interleaved `[A, B, B, A] x 8` (`K=16` coalesced draws per pass, `errs: []`):
     - **`2560x1440` (`high`, occluded `~35%`):** `0.3698 -> 0.1963 ms` (**`-47.01%` p10 / `-46.92%` p50 / `-47.14%` paired**, R2 `-52.90%` p10), parity **`100.0000% <= 1e-3`** (`gt1e3 = 0`, `maxAbs = 0.000977`, `0` NaNs, `181,953` lit pixels).
     - **`1920x1080` (`low`, occluded `~35%`):** `0.4055 -> 0.2000 ms` (**`-50.68%` p10 / `-44.71%` p50 / `-44.71%` paired**), parity **`100.0000% <= 1e-3`** (`gt1e3 = 0`, `maxAbs = 0.000244`, `0` NaNs, `94,104` lit pixels).
     - **`2560x1440` (`high`, open sky `0%` occlusion):** `0.4682 -> 0.3798 ms` (**`-18.89%` p10 / `-22.02%` p50 / `-21.73%` paired**), parity **`100.0000% <= 1e-3`** (`gt1e3 = 0`, `maxAbs = 0.000977`, `0` NaNs, `723,483` lit pixels).
     - **`1920x1080` (`low`, open sky `0%` occlusion):** `0.3950 -> 0.3128 ms` (**`-20.82%` p10 / `-28.89%` p50 / `-22.82%` paired**), parity **`100.0000% <= 1e-3`** (`gt1e3 = 0`, `maxAbs = 0.000488`, `0` NaNs, `406,970` lit pixels).
   - Rejected `f16` variants (`f16` on `VOut.color` / `wispMod` / `litTint` fell to `99.88%..99.96% <= 1e-3` when HDR plume radiance > `1.0`, `gt1e3 = 795..4,187`, `maxAbs = 0.003906`) and rejected standalone `depthReadOnly` (`+9.14%..+10.85%` standalone pass depth-load regression).

2. **Empirically Pareto-Optimal Passes (`0` sub-5% churn, untouched):**
   - **`GroundCoverPass` (`packages/render/src/groundcover/*`, X-rays `R1–R5`):**
     - `O1_vout_f16` (`+3.32%` `1440p` / `+0.29%` `1080p`), `O2_nrm_f16` (`-1.03%..-1.71%`, `3,477` `nr` diffs), `C3_vout24_f16` (`+3.54%`), `scatter` `f16` `classifyMaterial` (`-11.2%` cull = `< 0.5%` total), `noWorldN` (`-0.86%`), `noPrevVP` (`-1.46%` p10 / `+7.37%` paired), `rock` `f16` + `ndotl` guard (`-0.66%` under active cascades/HF shadows), `2-seg` LOD at `40/50/55/62/70 m` (all failed `< 99.99%` parity: `99.845%..99.985%`), analytic 9-comp wind Jacobian (`W1_noCutoff` `-18.7%`/`-4.9%` failed `1440p` parity `99.9766%`; `W1_near{16,24,32}` passed `99.998%..100%` but dropped below `5%` at `1080p` `-3.37%`..`-0.79%` with `+10..22%` cull cost and `48->64B` stride).
   - **`CavesLightingPass` (`packages/render/src/caves-lighting/*`):**
     - `CL_f16` (`-3.28%` `1440p` / `-3.15%` `1080p`, failed `90.2% <= 1e-3` parity, `maxAbs = 0.003906` from HDR > 1); `2tapNorm` (`-0.33%` `1440p`, failed `98.7%` parity on edges); `hoistPre` (`+0.03%`).
   - **`UndergroundCavesPass` (`packages/render/src/underground-caves/*`):**
     - Already `0.0116 ms` standalone (`0.0033 ms/draw` coalesced); `trivFS` ceiling `-4.32%` (`-0.0009 ms/draw`), `f16_noHw` `+1.55%` (`1440p`) / `-0.28%` paired (`99.9867%` `1080p`), and `hwDepth` `depthReadOnly` regressed `+77.5%..+153.6%` from forcing DRAM `depth32float` loads on TBDR vs sparse `textureLoad`.

## Verification

- `pnpm exec biome check packages/render/src/thermal-plumes` — pass (`4` files, `0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit` — pass (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/thermal-plumes/pass.test.ts src/caves-lighting/caves-lighting.test.ts src/underground-caves/pass.test.ts` — pass (`3/3` files, `18/18` tests).
- `pnpm exec tsx tools/check/src/cli.ts` & `pnpm --filter @arcward/web build` — verified cleanly.
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/thermal-plumes/pass.browser.test.ts src/caves-lighting/pass.browser.test.ts src/underground-caves/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` — run on queued Metal 3 GPU.
