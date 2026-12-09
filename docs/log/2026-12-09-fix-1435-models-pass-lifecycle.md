# Log: fix(#1435) — ModelPass sharedColorPass coalescing, deferred instance-buffer retirement, init/pass guards, and solar-opposition NaN guard

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`contracts`)
- **Issue:** `Closes #1435`
- **Branch:** `antigravity/fix-1435-models-pass-lifecycle`

## What I did

1. **M1.5 `sharedColorPass` TBDR coalescing & TAA dynres viewport/scissor (`packages/render/src/models/pass.ts`):**
   - Coalesces `ModelPass.encode()` directly into `ctx.sharedColorPass.encoder` when `useEqual && shared?.hasDepth` (keeping `TerrainPass -> TreesPass -> ModelPass -> GroundCoverPass -> FaunaPass -> OverviewSkirtPass -> HifiSkyPass` in one TBDR tile pass), sizing `setViewport` and `setScissorRect` from `ctx.targets?.internalWidth ?? ctx.width` / `internalHeight ?? ctx.height` with `Number.isFinite`, `>= 1`, and function guards.
   - Wraps standalone `ctx.encoder.beginRenderPass(desc)` in `try/finally`, guaranteeing `pass?.end()` and clearing `#color.view`, `#depth.view`, and `#depthReadOnly.view` unconditionally on both normal exit and draw throw.
2. **Zero-alloc 2-frame deferred `#instanceBuffer` retirement (`packages/render/src/models/pass.ts`):**
   - Replaces immediate `this.#instanceBuffer?.destroy()` on live capacity growth in `#ensureEntryCapacity()` with 2-slot `#retireBufPrev`/`#retireBufNow` queues flushed once per frame at the top of `#prepare()` and drained immediately in `destroy()`.
   - Adds OOM rollback in `#upload()` so a failed `indexBuffer` creation destroys any already-allocated `vertexBuffer`.
3. **Concurrent same-device `init()` cancellation & OOM resource cleanup (`packages/render/src/models/pass.ts`):**
   - Guards `init()` with a monotonic `#initToken` (incremented in `init()` and `destroy()`) and `try/catch` cleanup releasing acquired `ShadowResources`/`AmbientResources` on pipeline rejection or stale cancellation.
4. **Solar-opposition & zero-length normalization NaN guards (`packages/render/src/models/model.wgsl.ts`):**
   - Guards `in.normal`, `frame.sunDir.xyz`, and `L + V` lengths (`> 1e-8`) before normalizing in `modelShadingOf` and `modelLit`, preventing `NaN` specular pixels from poisoning HDR bloom/TAA at solar opposition.
5. **Added Node unit test suite (`packages/render/src/models/pass.test.ts`):**
   - Covers coalesced `sharedColorPass` + `960×540` TAA dynres viewport/scissor, standalone `try/finally` + attachment-view clearing on normal exit and throw, 2-frame deferred `#instanceBuffer` retirement + `destroy()` drain, stale concurrent same-device `init()` cancellation, and WGSL NaN guards.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint` (`biome check .`): **PASS** (`415` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/models/`: **5/5 files, 39/39 tests PASS** (`642 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/models/pass.browser.test.ts`: **1/1 file, 8/8 tests PASS** (`590 ms`, `4096 instances median 0.235 ms`, `0` WebGPU validation errors)
