# Session Log: Phase-4 Apple Metal 3 X-Ray & Optimization (`SolarCoronaPass`, `SandDevilsPass`, `MeadowFirefliesPass`, `CloudLightningPass`)

- **Tool / Model:** `antigravity` (`gemini-flash-next`, swarm worker `render-taa`, task `#9131`, Refs `#736`, `#2280`)
- **Date:** 2026-12-09
- **Base:** `origin/main` @ `0e7a344f`
- **Branch:** `antigravity/perf-736-render-sand-cloud-corona-fireflies-metal3`

## Summary of Methodology & Decisions

All four passes were evaluated on Apple Metal 3 (`hasF16: true`, `hasTs: true`, `errs: []`) via single-submit clock-warmed ABBA (`[A, B, B, A] x 8`) and `rgba16float` readback parity across `2560x1440` and `1920x1080` in open-sky (`depth = 0.0`) and 50%-occluded (`ndcX < 0.0 -> depth = 0.25`) scenes:

### 1. `SolarCoronaPass` (`packages/render/src/solar-corona/`) — **KEPT (`-46.89%..-61.39%` @ `100.0000%` BIT-EXACT `gt1e3 = 0, maxAbs = 0`)**
- **Root Cause Found via X-Ray:** On the coalesced `ro-depth` pipeline, `createSharedColorPipelines` forced `depthCompare: 'always'` while `fs()` sampled `depthTex` per pixel via `textureDimensions` + `textureLoad`, and `vs()` did not reference `depthTex`. Switching directly to hardware reversed-Z `depthCompare: 'greater-equal'` without a vertex `depthTex` reference (`hwDepth_noVsGuard` in R1) triggered a massive Apple Metal 3 scheduling hazard (`p10` jumped `0.52..0.75 ms -> 2.36..3.44 ms`, `p50 -> 11.17..14.35 ms`).
- **Production Change:**
  - `solar-corona.wgsl`: added `override SC_HW_DEPTH: bool = false;`, retained `let depthDims = textureDimensions(depthTex, 0)` with non-DCE `select(0.0, 2.0, depthTexMissing)` in `vs()`, and gated the fallback `textureLoad(depthTex)` depth rejection inside `if (!SC_HW_DEPTH)` in `fs()` (preserving `cosAng < SC_OUTER_COS_MIN` before `textureLoad` for depthless / writable-depth fallback).
  - `solar-corona/pass.ts`: updated `binding: 1` visibility to `GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT`, built `depthless` (`SC_HW_DEPTH = 0`) and `ro-depth` (`SC_HW_DEPTH = 1`, `depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, `SCENE_DEPTH_FORMAT`) sequentially with `#initToken !== token` cancellation checks, and guarded `typeof ctx.encoder.beginRenderPass !== 'function'` on standalone fallback.
  - `#8544` IP scrub: cleaned legacy comments in `solar-corona/{model.ts,pass.ts,solar-corona.wgsl}`.
  - Rejected in R2: extra VS color/tint hoist (`vsHoist`) and partial `f16` ALU (`safeF16`) added varying overhead / minor precision drift without improving over clean `SC_HW_DEPTH = 1`.
- **Measured Metal 3 ABBA (`K = 8` draws/pass & `K = 1` real single draw):**
  - `f16` (`K = 8`):
    - `1440p occ`: `0.6398 -> 0.2620 ms` (`-59.05%` p50, `-61.20%` pairedMed, `-38.69%` p10), `pctOk = 100.0000%`, `litPx = 156,846`, `gt1e3 = 0`, `maxAbs = 0`, `nans = 0`
    - `1440p sky`: `0.8878 -> 0.3774 ms` (`-57.49%` p50, `-57.45%` pairedMed, `-40.03%` p10), `pctOk = 100.0000%`, `litPx = 313,352`, `gt1e3 = 0`, `maxAbs = 0`, `nans = 0`
    - `1080p occ`: `0.9553 -> 0.4389 ms` (`-54.06%` p50, `-59.72%` pairedMed, `-63.56%` p10), `pctOk = 100.0000%`, `litPx = 88,225`, `gt1e3 = 0`, `maxAbs = 0`, `nans = 0`
    - `1080p sky`: `0.6112 -> 0.2625 ms` (`-57.06%` p50, `-57.44%` pairedMed, `-35.79%` p10), `pctOk = 100.0000%`, `litPx = 176,267`, `gt1e3 = 0`, `maxAbs = 0`, `nans = 0`
  - `pure-f32` fallback (`K = 8`):
    - `1440p occ`: `0.6113 -> 0.2454 ms` (`-59.86%` p50, `-61.29%` pairedMed, `-46.26%` p10), `100.0000%` (`gt1e3 = 0`, `maxAbs = 0`)
    - `1440p sky`: `0.8816 -> 0.3767 ms` (`-57.27%` p50, `-57.22%` pairedMed, `-30.95%` p10), `100.0000%` (`gt1e3 = 0`, `maxAbs = 0`)
    - `1080p occ`: `0.6401 -> 0.2489 ms` (`-61.12%` p50, `-61.39%` pairedMed, `-46.82%` p10), `100.0000%` (`gt1e3 = 0`, `maxAbs = 0`)
    - `1080p sky`: `0.8229 -> 0.3673 ms` (`-55.36%` p50, `-57.91%` pairedMed, `-33.63%` p10), `100.0000%` (`gt1e3 = 0`, `maxAbs = 0`)
  - Real `K = 1` single-draw (`f16`):
    - `1440p occ`: `0.5442 -> 0.2616 ms` (`-51.93%` p50, `-51.97%` pairedMed)
    - `1440p sky`: `0.6340 -> 0.2970 ms` (`-53.16%` p50, `-53.16%` pairedMed)
    - `1080p occ`: `0.1229 -> 0.0653 ms` (`-46.89%` p50, `-46.88%` pairedMed)
    - `1080p sky`: `0.1364 -> 0.0668 ms` (`-51.02%` p50, `-50.93%` pairedMed)
  - `depthless` fallback (`K = 8`): `0.00%..+0.25%` pairedMed (`100.0000%` `gt1e3 = 0`, `maxAbs = 0` — zero regression).

### 2. `SandDevilsPass` (`packages/render/src/sand-devils/`) — **Pareto Shader (`0` WGSL churn) + `pass.ts` Hygiene**
- R2 ABBA showed `sand-devils.wgsl` fragment headroom (`trivFS`) of only `+0.12%..-0.89%` pairedMed (`litPx = 10,468..23,157`), and `noDiscard` / `vsFlat` within `0.00%..+1.30%`; `sand-devils.wgsl` kept untouched (`0` churn).
- Fixed `sand-devils/pass.ts` PR hygiene (clearing `LEGACY_MISSING_VIEWPORT_PASSES` entry): added 5-arg `applySharedColorViewport` on standalone fallback `beginRenderPass`, added `!ctx?.view || !ctx.frameUniforms || !ctx.depthView` and standalone `!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'` guards, and accepted `shared.hasReadOnlyDepth` alongside `shared.hasDepth` for coalescing; added unit tests in `sand-devils/pass.test.ts`.

### 3. `MeadowFirefliesPass` (`packages/render/src/meadow-fireflies/`) — **Pareto Shader (`0` WGSL churn) + `pass.ts` Hygiene**
- R1/R2 ABBA showed `meadow-fireflies.wgsl` fragment headroom (`trivFS`) of `0.00%..-0.28%` (`litPx = 658..8,411`); `meadow-fireflies.wgsl` kept untouched (`0` churn).
- Fixed `meadow-fireflies/pass.ts` PR hygiene (clearing `LEGACY_MISSING_VIEWPORT_PASSES` entry): added 5-arg `applySharedColorViewport` on standalone fallback `beginRenderPass`, added missing `frameUniforms`/`colorView`/`depthView`/`beginRenderPass` guards, and accepted `shared.hasReadOnlyDepth` for coalescing; added unit tests in `meadow-fireflies/pass.test.ts`.

### 4. `CloudLightningPass` (`packages/render/src/cloud-lightning/`) — **Pareto Optimal (`0` changes)**
- R1/R2 ABBA showed `optF32`, `vsFlat`, `noDiscard`, and `safeF16` within `0.00%..+0.79%` pairedMed (`litPx = 217,189..975,862`); full `f16` FS failed parity (`99.9772% < 99.99%`) at `-0.11%..-0.32%`, and `trivFS` reached `-1.60%..-3.50%` pairedMed (`< 5%` ROP-bound); `pass.ts` already had 5-arg `applySharedColorViewport` on both coalesced and standalone paths inside nested `try/finally`. Left completely untouched (`0` churn).

## Verification
- `./node_modules/.bin/biome check packages/render/src/solar-corona packages/render/src/sand-devils packages/render/src/meadow-fireflies`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/solar-corona src/sand-devils src/meadow-fireflies src/cloud-lightning` (`4/4` files, `22/22` tests PASS)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/solar-corona/pass.browser.test.ts src/sand-devils/pass.browser.test.ts src/meadow-fireflies/pass.browser.test.ts src/cloud-lightning/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` (`5/5` files, `12/12` tests PASS in `2.18s`, `f16=true`, `sw=false`)
- `node tools/check/src/cli.ts` (`17/17` guards PASS)
- `pnpm --filter @arcward/tool-check test`
- `pnpm --filter @arcward/web run build`
