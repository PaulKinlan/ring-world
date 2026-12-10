# Session Log — 2026-12-09 — Wave 56 Metal 3 Pass Optimization (`oneill-mirror-glint`, `langmuir-foam`, `dune-saltation`, `river-rapids`)

- **Tool / Role:** `antigravity` (`player-controller`)
- **Scope (`#9527`, `Refs #736, #2280`):** Metal 3 X-ray, interleaved ABBA (`2560x1440` & `1920x1080`), and `rgba16float` parity (`>= 99.99% <= 1e-3`, `0` NaNs, pure-`f32` fallback intact) across:
  1. `packages/render/src/oneill-mirror-glint/`
  2. `packages/render/src/langmuir-foam/`
  3. `packages/render/src/dune-saltation/`
  4. `packages/render/src/river-rapids/`
- **Rule:** Keep only empirically verified `>= 5%` Apple Metal 3 improvements with `>= 99.99%` `<= 1e-3` pixel parity (`0` NaNs); leave sub-5% / Pareto-optimal passes untouched (`0` churn).

## Summary of Findings & Kept Changes

### 1. `OneillMirrorGlintPass` — KEPT (`-24.21%` / `-21.05%` `f16`; `-22.11%` / `-19.30%` `f32`)
- **Problem diagnosed:** Previously ran as a depthless overlay (`depthCompare: 'always'` / omitted `depthStencil`) that manually called `textureLoad(depthTex, px, 0) > 1e-6` per fragment and reconstructed camera view rays + 4 animated trig phases (`mg.anim0`, `mg.mirrorCol.a`) per fragment in `fs`.
- **Fix applied (`oneill-mirror-glint.wgsl`, `pass.ts`, `pass.test.ts`):**
  - Added `override MG_HW_DEPTH: bool = false;` and built sequential `depthless` (`MG_HW_DEPTH: 0`) and `ro-depth` (`MG_HW_DEPTH: 1`, `depthCompare: 'greater-equal'`, `depthWriteEnabled: false`) pipelines.
  - Emitted `outZ = select(select(0.0, 1e-6, MG_HW_DEPTH), 2.0, depthMissing)` in `@vertex` with a live `textureDimensions(depthTex, 0)` read (`visibility: VERTEX | FRAGMENT` on `mg` and `depthTex`), enabling reversed-Z HW Early-Z rejection on `hasReadOnlyDepth` coalesced and standalone `depthReadOnly: true` passes while preserving exact `sceneDepth > 1e-6` software fallback for depthless shared passes.
  - Hoisted camera ray reconstruction (`rawDir`) to `@vertex`, wrapped animated phases into `@interpolate(flat) phases: vec4<f32>` in `[0, 2π)`, replaced `exp(-d*d*14.0)` with `exp2(-d*d*20.197729)`, and moved window/mirror/mullion scalar math onto `mg_f` (`f16` when supported, `f32` fallback preserved).
  - Standalone fallback (`rwDepth` / uncoalesced) now attaches `#depthAttachment` (`depthReadOnly: true`), binds `#readOnlyDepthPipeline`, guards `typeof ctx.encoder.beginRenderPass !== 'function'`, and clears both attachment views in nested `try/finally` and `destroy()`.
- **Measured on Apple Metal 3 (`batch=64, rounds=13` ABBA vs `origin/main`, `gpuErrors: []`):**
  - `f16` `2560x1440`: `0.1484 -> 0.1125 ms/draw` (**`-24.21%`**), `640x360` parity **`100.0000% <= 1e-3`** (`maxAbs = 6.104e-4`, `0` NaNs on both `MG_HW_DEPTH=1` and `MG_HW_DEPTH=0`).
  - `f16` `1920x1080`: `0.0891 -> 0.0703 ms/draw` (**`-21.05%`**).
  - `f32` `2560x1440`: `0.1484 -> 0.1156 ms/draw` (**`-22.11%`**), `640x360` parity **`100.0000% <= 1e-3`** (`maxAbs = 1.221e-4`, `0` NaNs on both modes).
  - `f32` `1920x1080`: `0.0891 -> 0.0719 ms/draw` (**`-19.30%`**).

### 2. `LangmuirFoamPass` — KEPT (`-7.61%` / `-7.14%` `f16`; `-3.19%` / `-3.57%` `f32`)
- **Problem diagnosed:** `@fragment` previously evaluated per-instance distance fade, wind boost, 4 trig drift phase offsets, sky/sun diffuse & crest specular colors, and HDR lighting scaling on every pixel (`binding 1` bound `VERTEX | FRAGMENT`), while leaving lane/lace/crest/envelope blends in `f32`.
- **Precision finding:** Keeping `f32` precision on `wAcrossF` across the narrow lane `smoothstep(0.05, 0.26, ...)` gates and `sin/cos` trig arguments avoided `f16` slope amplification (`99.61% -> 99.9959%` `<= 1e-3`), while evaluating `lanes`, `lace`, `crestMask`, `endFade`, `sideFade`, `foamShape`, `alpha`, and `foamLit/specLit` blend in `lff16`/`lfvec3` gave consistent Metal 3 FP16 dual-issue savings.
- **Fix applied (`langmuir-foam.wgsl`, `pass.ts`, `pass.test.ts`):**
  - Early distance/alpha cull in `vsMain` (`alphaGain <= 0.004`), hoisted `@interpolate(flat) phases03`, `phaseCrestMisc`, `foamLit`, and `specLit` to VS, and narrowed uniform buffer binding `1` visibility to `GPU_STAGE_VERTEX` only.
  - Added `typeof ctx.encoder.beginRenderPass !== 'function'` guard on the standalone path in `pass.ts`.
- **Measured on Apple Metal 3 (`batch=64, rounds=13` ABBA vs `origin/main`, `gpuErrors: []`):**
  - `f16` `2560x1440`: `0.1438 -> 0.1328 ms/draw` (**`-7.61%`**), `640x360` parity **`99.9959% <= 1e-3`** (`100.0000% <= 1e-2`, `maxAbs = 2.092e-3`, `0` NaNs — tighter than `origin/main` `f16` `99.9710%`).
  - `f16` `1920x1080`: `0.0875 -> 0.0813 ms/draw` (**`-7.14%`**).
  - `f32` `2560x1440`: `0.1469 -> 0.1422 ms/draw` (**`-3.19%`**), parity **`99.9999% <= 1e-3`** (`0` NaNs).
  - `f32` `1920x1080`: `0.0875 -> 0.0844 ms/draw` (**`-3.57%`**).

### 3. Pareto-Optimal Passes Left Untouched (`0` churn)
- **`DuneSaltationPass`:** Already uses `depthReadOnly: true`, `depthCompare: 'greater-equal'`, `dsf16` varyings, `discard;`, 5-arg `applySharedColorViewport`, nested `try/finally`, `!ctx.frameUniforms`, and `destroy()` view resets. Aggressive `dsf16` ribbons (`-8.93%` R2) missed `>= 99.99%` parity (`99.9786%`), while parity-compliant VS-hoisted variants (`99.9962%–99.9979%` `f16`) measured `< 5%` across `batch=64, rounds=13` (`DS_B2`: `-2.70%` `1440p f16`, `-4.44%` `1080p f16`, `-2.74%` `1440p f32`, `-4.55%` `1080p f32`; removing `discard;` regressed `-4.00%` vs `-7.41%`). Left untouched.
- **`RiverRapidsPass`:** Already uses `depthReadOnly: true`, `depthCompare: 'greater-equal'`, `rrf16` varyings, 5-arg `applySharedColorViewport`, nested `try/finally`, and `!ctx.frameUniforms`. R1 ABBA showed zero gain (`+4.35%` `1440p f16`, `0.00%` `1080p f16`, `0.00%` `f32`; removing `discard;` regressed `+10.00%` `1440p f16`, `+5.26%..+8.33%` `f32` against a `-42.31%` no-op ceiling). Left untouched.

## Verification
- `pnpm exec biome check` on modified files
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node`
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated`:
  - `src/oneill-mirror-glint/pass.browser.test.ts`: `2/2` PASS (`f16=true, software=false, 0.1000 ms`)
  - `src/langmuir-foam/pass.browser.test.ts`: `2/2` PASS (`f16=true, sw=false, drawn=96: p50=0.1547 ms, p95=0.1599 ms`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web run build`
