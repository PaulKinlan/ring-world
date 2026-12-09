# 2026-12-09 — `horizon-skirt`: M1.5 prepass + TBDR `sharedColorPass` coalescing & reflective distant ocean (`#1090`)

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-1090-horizon-skirt`
**Issue:** `#1090` (`Refs #736`)

## What was done

1. **M1.5 Prepass + TBDR Pass Coalescing (`packages/render/src/horizon-skirt/pass.ts`, `skirt.wgsl`):**
   - Implemented `FrameHookPass` (`prepassKind = 'opaque'`, `hasPrepassWork`, `preparePrepass(ctx)`, `prepass(ctx, pass)`) with `#prepassPipeline` (`fsPrepass`) writing reversed-Z depth, octahedral cylinder-rotated `normalRoughness`, and unjittered `prevViewProj` `motion` directly into `PrepassPass`'s `prepass.opaque` pass.
   - Added `#pipelineEqual` (`depthWriteEnabled: false`, `depthCompare: 'equal'`) and coalesced `encode(ctx)` directly into `(ctx as HifiFrameContext).sharedColorPass` whenever `prepassRan && shared?.hasDepth`, resetting viewport and scissor to `(ctx.width, ctx.height)` and opening `0` extra `GPURenderPassEncoder` passes.
   - Reused prepared `uniformBuffer` writes across `preparePrepass`/`prepass`/`encode` within the same `frameSeq`, and wrapped standalone fallback passes (`#passDescEqual` `depthReadOnly: true` and M1 `#passDesc` writable depth) in `try/finally` clearing attachment views.

2. **Seamless Reflective Ocean Horizon, Ring-Scale Relief & Mesh Density (`skirt.wgsl`, `geometry.ts`):**
   - Added grazing Schlick Fresnel (`F0 = 0.02`) sky reflection, horizon lift, sun-forward atmospheric glow, and distance-broadened GGX sun glint for `waterMask` texels so the `14–16 km` `WaterPass` edge transitions seamlessly into the `16–280 km` ocean horizon.
   - Replaced hardcoded `0.00022` relief slope scaling with physical 2-texel spans derived from `skirt.ring` and `skirt.tex` (accurate across all 5 ring classes from Small to Orbital), and rotated local surface normals onto the curved inner cylinder (`cylCosSin`).
   - Capped downward bias growth at `SKIRT_BIAS_MAX_RADIUS_M = 24_000` m (`18..210 m` beneath resident CDLOD/Water tiles) so `50–280 km` mountain ranges and ocean horizons no longer drop by `2.26 km`.
   - Raised polar mesh resolution from `96 × 24` (`4,608` tris) to `160 × 32` (`10,240` tris, single bufferless draw) for smoother curved horizon silhouettes.

3. **Tests (`packages/render/src/horizon-skirt/pass.test.ts`, `pass.browser.test.ts`):**
   - Added Node unit test verifying M1.5 `preparePrepass` + `prepass` + coalesced `encode` opens `0` render passes, reuses `writeBuffer` (`1` call), resets viewport/scissor, and handles depthless `sharedColorPass` (`horizon-skirt.equal`) and M1 (`prepassRan: false`) fallbacks.
   - Added Chromium WebGPU test verifying full M1.5 prepass -> coalesced `depthReadOnly` equal-depth rendering (`0` validation errors) and grazing Fresnel sky reflection lifting distant water radiance above matte dark albedo.

## Verification & Real Apple Metal 3 Measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `@arcward/render` `typecheck` & `lint` (`349` files, `0` issues): **PASS**
- `@arcward/render` Node Vitest (`src/horizon-skirt/geometry.test.ts`, `src/horizon-skirt/pass.test.ts`): **2/2 files, 6/6 tests PASS**
- `@arcward/render` Chromium WebGPU (`src/horizon-skirt/pass.browser.test.ts`, `src/frame/hifi.browser.test.ts`): **2/2 files, 7/7 tests PASS** (`[horizon-skirt] encodeMs=0.005`, `factor=1.00x`, `0` WebGPU validation errors)
- `pnpm --filter @arcward/tool-bench run bench --visual --hardware` (**Apple Metal 3**, `1920×1080`): **4/4 PASS**
  - `ref-first-light`: `0.08%` changed (mean Δ=0.18)
  - `ref-from-the-ridge`: `0.01%` changed (mean Δ=0.04)
  - `ref-into-the-star`: `0.13%` changed (mean Δ=0.17)
  - `ref-long-dusk`: `0.02%` changed (mean Δ=0.01)
- Real Chrome Apple Metal 3 live capture (`/r/kulnon-berosrus/ba-bil?t=0.435`, `1440×900 high`, all 16 M1.5 passes, `0` console/page errors):
  - **`gpu.horizon-skirt`: `1.24 ms` -> `0.18 ms` (6.9× faster, `-1.06 ms/frame`)**
  - `Main thread 16.7 ms avg, 60 fps, worst 16.7 ms`
  - Visual check: luminous grazing Fresnel sky reflection blends seamlessly across the distant bay horizon with zero matte seam or horizon sink.
