# 2026-12-09 — `waterfalls`: depthless `sharedColorPass` TBDR coalescing (`#1147`)

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-1147-waterfalls-coalesce`
**Issue:** `#1147` (`Refs #736`)

## What was done

1. **Manual exact reversed-Z scene depth occlusion (`packages/render/src/waterfalls/waterfalls.wgsl`):**
   - Added `occludedBySceneDepth(pixelPos, fragDepth)` sampling the already-bound `depthTex` (`@binding(2)`) and discarding when `fragDepth <= rawD` (bit-exact equivalent of `depthCompare: 'greater'` reversed-Z).
   - Applied as an early discard at the top of `fsRibbon` (before lighting/noise ALU) and before FBM evaluation in `fsBillboard`; `fsVolume` already used manual depth clamping via `readSceneDistM`.

2. **Depthless pipelines & `sharedColorPass` TBDR coalescing (`packages/render/src/waterfalls/pass.ts`):**
   - Removed `depthStencil` from all 3 pipelines (`ribbon`, `volume`, `billboard`) and removed `#depthAttachment` from `#passDesc`.
   - In `encode(ctx)`, when `(ctx as HifiFrameContext).sharedColorPass` is open with `!shared.hasDepth` (the M1.5 `[280 .. 800)` post-opaque pass opened by `WaterPass`/`AtmosphereHifiApplyPass`), reset viewport/scissor to `(fbW, fbH)` and draw directly into `shared.encoder` with `0` extra `beginRenderPass` calls — allowing `Water -> Atmo -> Waterfalls -> Clouds -> MicroLife -> Craft` to execute in one continuous TBDR render pass.
   - Wrapped standalone depthless fallback (`#passDesc`, also coalesceable by downstream `CloudsPass`) in `try/finally` clearing `#colorAttachment.view`.

3. **Tests (`packages/render/src/waterfalls/pass.test.ts`):**
   - Added unit test covering depthless `sharedColorPass` coalescing (`0` `beginRenderPass` calls, viewport/scissor reset, no `.end()`), depth-attached fallback (`depthStencilAttachment === undefined`), and `try/finally` pass cleanup on draw throw.

## Verification & Real Apple Metal 3 Measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `@arcward/render` `typecheck` & `lint` (`351` files, `0` issues): **PASS**
- `@arcward/render` Node Vitest (`src/waterfalls/`): **5/5 files, 23/23 tests PASS**
- `@arcward/render` Chromium WebGPU (`src/waterfalls/pass.browser.test.ts`): **1/1 file, 5/5 tests PASS** (`golden waterfalls-128x72.json: 0.14% pixels differ`, `< 2.0%`, `0` WebGPU validation errors)
- `pnpm --filter @arcward/tool-bench run bench --visual --hardware` (**Apple Metal 3**, `1920×1080`): **4/4 PASS** (`ref-first-light` `0.08%`, `ref-from-the-ridge` `0.01%`, `ref-into-the-star` `0.13%`, `ref-long-dusk` `0.02%`)
- Real Chrome Apple Metal 3 live capture (`/r/kulnon-berosrus/ba-bil?t=0.435`, `1440×900 high`, all 16 M1.5 passes, `0` console/page errors):
  - **`gpu.waterfalls`: `0.97 ms` -> `0.00 ms` ✓ OK** (fully coalesced into the shared post-opaque TBDR pass, eliminating the mid-chain VRAM flush/reload before `CloudsPass`)
  - `Main thread 16.7 ms avg, 60 fps, worst 16.7 ms`
