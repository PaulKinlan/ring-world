# 2026-12-14 — `perf(render)` Coalesce `world-markings` and `world-screens` into `ctx.sharedColorPass` (`#6150`)

- **Branch:** `antigravity/perf-6150-coalesce-markings-screens`
- **Issue:** `#6150`
- **Pull request:** `#6225` (supersedes pre-rewrite `#6155`)

## Root Cause
- Both `packages/render/src/world-markings/pass.ts` (`order = 245`, `depthReadOnly: true`, samples `ctx.depthView` as `texture_depth_2d`) and `packages/render/src/world-screens/pass.ts` (`order = 254`, read-only depth when `prepassRan === true`) execute inside the `[200, 270)` `ColorPassCoalescer` band in `packages/render/src/frame/renderer.ts` but unconditionally opened standalone `ctx.encoder.beginRenderPass(...)` calls, flushing any open `rgba16float` + `depth32float` TBDR pass.

## Summary of Changes
1. **`packages/render/src/world-markings/pass.ts` (`880` LOC) & `packing.ts` (`281` LOC):**
   - Added `lastCoalesced` tracking (`false` at start of `encode` / on `destroy()`), checked `shared = (ctx as HifiFrameContext | undefined)?.sharedColorPass` with `canCoalesce = Boolean(shared?.encoder && shared.hasDepth && shared.hasReadOnlyDepth === true)` (matching WebGPU's requirement that `@group(0)` depth texture sampling only occurs inside a read-only-depth render pass, following `#6014`), and shared a single zero-allocation `#recordDraw(...)` helper across coalesced (`shared.encoder`) and standalone (`ctx.encoder.beginRenderPass`) paths.
   - Extracted pure ring-wrapping and OBB instance packing helpers into `packages/render/src/world-markings/packing.ts` and re-exported them cleanly from `pass.ts`.
2. **`packages/render/src/world-screens/pass.ts` (`703` LOC) & `mips.ts` (`132` LOC):**
   - Added `lastCoalesced` tracking, checked `canCoalesce = Boolean(shared?.encoder && shared.hasDepth && (usePrepassDepth || shared.hasReadOnlyDepth !== true))` so the prepass depth-tested `litTestPipeline` (`depthWriteEnabled: false`) coalesces into either read-only or writable depth shared passes, the non-prepass `litPipeline` (`depthWriteEnabled: true`) coalesces into writable depth shared passes while cleanly falling back when `shared.hasReadOnlyDepth === true` (avoiding WebGPU depth-write validation errors), and extracted a shared zero-allocation `#recordDraws(...)` helper.
   - Extracted per-screen mip-chain rebuild helpers into `packages/render/src/world-screens/mips.ts`.
3. **Unit & Browser Regression Tests:**
   - Added Node unit tests in `packages/render/src/world-markings/pass.test.ts` and `packages/render/src/world-screens/screens.test.ts` verifying zero `beginRenderPass` calls when coalescing, dynamic-resolution viewport application, fallback guards (`hasReadOnlyDepth`, `hasDepth: false`), and `lastCoalesced` reset behavior.
   - Added real-WebGPU `Renderer` + `ColorPassCoalescer` integration tests in `packages/render/src/world-markings/pass.browser.test.ts` and `packages/render/src/world-screens/pass.browser.test.ts` asserting `r.stats.coalescedGpuPasses` membership, pixel correctness, and zero validation errors.
