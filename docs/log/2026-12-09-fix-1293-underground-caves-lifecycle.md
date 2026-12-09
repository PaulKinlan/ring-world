# Session log: fix underground-caves async pipeline init, coalesced internal viewport, and render-pass cleanup (#1293)

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** #1293 (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-1293-underground-caves-lifecycle`
- **Scope:** `packages/render/src/underground-caves/{pass.ts,pass.test.ts}` and this log file.

## Fixes

1. **Async pipeline compilation + `#initToken` cancellation (`pass.ts`):**
   - Uses `createRenderPipelineAsync` (falling back to `createRenderPipeline` on minimal mocks) with `#initToken` incremented in `init()` and `destroy()`, destroying `paramsBuffer` immediately if `destroy()` or a newer `init()` raced with compilation, and wrapping `destroy()` cleanup in `try/catch`.
2. **TAA dynamic-resolution coalesced viewport/scissor (`pass.ts`):**
   - Resolves coalesced `sharedColorPass` viewport/scissor from `targets.internalWidth`/`internalHeight` (falling back to `ctx.width`/`ctx.height`) and guards `setViewport` / `setScissorRect` with `typeof ... === 'function'`.
3. **Standalone `beginRenderPass` `try/finally` + attachment cleanup (`pass.ts`):**
   - Wraps standalone render-pass recording in `try/finally` so `rp.end()` always runs and `#colorAttachment.view` is cleared unconditionally after every frame.
4. **Tests (`pass.test.ts`):**
   - Added Node lifecycle assertions for stale async init cancellation, internal-res coalesced viewport/scissor sizing (`1280x720` inside `1920x1080` output), and `try/finally` closure + attachment view clearing on draw throw.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `tsc --noEmit` & `biome check .`: PASS (`0` issues)
- `@arcward/render` Node (`src/underground-caves/`): **2/2 files, 7/7 tests PASS**
- `@arcward/render` Chromium WebGPU (`src/underground-caves/pass.browser.test.ts`): **1/1 file, 3/3 tests PASS** (`0.080 ms` warm CPU)
