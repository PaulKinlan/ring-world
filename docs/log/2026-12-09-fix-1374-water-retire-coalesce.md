# 2026-12-09 — `fix-1374-water-retire-coalesce` (`WaterPass` & `GpuWaterTileCache` lifecycle, coalescing, and TAA dynres fixes)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1374  
**Branch:** `antigravity/fix-1374-water-retire-coalesce`

## What changed

1. **2-frame deferred texture-array retirement (`packages/render/src/water/tiles.ts`):**
   - `GpuWaterTileCache.resize()` previously destroyed replaced `surfaceBed` and `meta` 2D-array textures synchronously inside `WaterPass.#prepareFrame()` when quality upgraded (`low`/`medium` 96 layers -> `high` 256 layers), risking WebGPU / Metal 3 `Destroyed texture used in a submit` while in-flight command buffers or an earlier prepass on the same encoder still referenced them.
   - Replaced synchronous destruction with zero-allocation `#retirePrev` / `#retireNow` retirement queues and `flushRetired()` (called once per frame at the top of `WaterPass.#prepareFrame()` before resize/early-out, and drained immediately in `GpuWaterTileCache.destroy()`).
2. **Coalesced underwater overlay + TAA dynres internal viewport/scissor (`packages/render/src/water/pass.ts`):**
   - `WaterPass.encode()` now applies `setViewport(0, 0, fbW, fbH, 0, 1)` and `setScissorRect(0, 0, fbW, fbH)` using internal target dimensions (`ctx.targets?.internalWidth ?? ctx.width`, `ctx.targets?.internalHeight ?? ctx.height`) whenever drawing into an open depthless `ctx.sharedColorPass`.
   - Coalesces the underwater fog/tint fullscreen draw (`subDepth > 0`) into the same depthless `ctx.sharedColorPass` instead of calling `ctx.encoder.beginRenderPass(this.#uwPassDesc)` while `sharedColorPass` is active (avoiding WebGPU encoder-lock validation errors and eliminating a redundant full-screen TBDR color load/store pass).
3. **Standalone pass `try/finally` & attachment view cleanup (`packages/render/src/water/pass.ts`):**
   - Wrapped standalone `#passDesc` and `#uwPassDesc` render passes in `try/finally` calling `.end()` and resetting `#colorAttachment.view` / `#uwColorAttachment.view` to `undefined`; cleared both fields in `destroy()`.
4. **Clamped `sceneDepthTex` load (`packages/render/src/water/water.wgsl`):**
   - Clamped `vec2<i32>(in.pos.xy)` against `max(vec2<i32>(textureDimensions(sceneDepthTex, 0)) - vec2<i32>(1), vec2<i32>(0))` before `textureLoad(sceneDepthTex, depthPx, 0)` and reused `depthDims` for refraction depth rejection.
5. **Regression tests (`packages/render/src/water/{tiles,pass}.test.ts`):**
   - Updated `GpuWaterTileCache.resize()` and `WaterPass` quality-upgrade tests to verify 2-frame deferred destruction and immediate drain on `destroy()`.
   - Added unit coverage for coalesced underwater overlay drawing with TAA dynres internal viewport/scissor, standalone render-pass `try/finally` + attachment view cleanup on draw throw, and clamped `sceneDepthTex` WGSL load.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render lint`: PASS (`385` files, `0` issues)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render exec vitest run src/water/math.test.ts src/water/tiles.test.ts src/water/pass.test.ts`: **3/3 files, 24/24 tests PASS**
- Chromium WebGPU `packages/render/src/water/pass.browser.test.ts`: **1/1 file, 3/3 tests PASS** (`345 ms`, including flowing river, `waterSurface` prepass, and submerged underwater fog).
