# Fix #746: WaterfallsPass re-init/mid-init GPU leak fixes and non-finite guards

- **Date:** 2026-12-08
- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `waterfalls`
- **Issue:** #746 (`bug(render/waterfalls): fix WaterfallsPass re-init/mid-init GPU buffer leaks and add non-finite cull/mist/ribbon guards`)
- **Branch:** `antigravity/fix-746-render-waterfalls-guards`

## What changed

Strictly inside `packages/render/src/waterfalls/**`:

1. **`packages/render/src/waterfalls/pass.ts`**
   - Added monotonic `#initToken` fenced across `Promise.all([createRenderPipelineAsync x 3])`.
   - Called `this.destroy()` at the start of `init()`, moved all 10 `GPUBuffer` allocations post-await inside `try { ... } catch (err) { this.destroy(); throw err; }` so re-`init()`, mid-`init()` `destroy()`, and partial-init throws leak zero GPU buffers and never install zombie pipelines.
   - Cleared `#colorAttachment.view`, `#depthAttachment.view`, `#ring`, and index/draw counters in `destroy()`.
   - Guarded `setAnimationTime` and `encode()` against non-finite `timeS`, `windS`/`windU`, `ctx.view.*`, `ctx.width`/`ctx.height`, and `ctx.ring.{circumferenceM,radiusM,widthM}`.
2. **`packages/render/src/waterfalls/cull.ts`**
   - Guarded `evaluateWaterfallVisibility` and `cullWaterfallsInto` against non-finite/non-positive ring, camera, feature, and `maxInstances` inputs.
3. **`packages/render/src/waterfalls/mist.ts`**
   - Guarded `mistLifecycleAlpha`, `fillMistBillboardsInto`, and `fillMistVolumesInto` against non-finite/non-positive `phase`, `camH`, `radiusM`, `timeS`, `windS`, `windU`, and instance caps.
4. **`packages/render/src/waterfalls/ribbon.ts`**
   - Validated positive safe-integer segment counts and Uint16 (`<= 65535` vertex) limit in `buildRibbonMesh`, and guarded `ribbonLipOverlapM`/`ribbonPlungeSinkM` against non-finite inputs.
5. **Regression tests**
   - Added `packages/render/src/waterfalls/pass.test.ts` covering re-`init()` buffer cleanup, mid-`init()` `destroy()` cancellation, partial `createBuffer` OOM cleanup, and non-finite cull/mist/ribbon guards.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/render`: `typecheck` PASS, `lint` PASS (`311` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/waterfalls/`: **5/5** files, **19/19** tests PASS (`377 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/waterfalls/pass.browser.test.ts`: **1/1** file, **5/5** WebGPU tests PASS (`503 ms`; golden `0.14%` pixels differ)
