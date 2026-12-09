# 2026-12-09 — Guard PostPass compute/render passes, release swapchain view refs, and defer bloom mip retirement (#1265)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** `#1265`
- **Branch:** `antigravity/fix-1265-post-lifecycle`

## Root Cause
Audit of `packages/render/src/post/{pass,tonemap,bloom,exposure}.ts`:
1. `PostPass.encodePost()`, `TonemapStage.encode()`, `BloomPyramid.encode()`, and `AutoExposure.encode()` did not wrap `beginComputePass` / `beginRenderPass` in `try/finally`, and `TonemapStage.encode()` called `#pipelineFor(opts.outputFormat)` inside the open render pass rather than before opening it.
2. `TonemapStage` left `this.#attachment.view = opts.outputView` set after `pass.end()`, and `PostPass` left `#standaloneOpts` / `#exposureOpts` / `#tonemapOpts` holding strong references to `opts.encoder`, `opts.sourceView`, `opts.outputView`, `opts.outputTexture`, `bloomView`, `artDials`, and `extraHooks` across frames.
3. `BloomPyramid.#releaseSlots()` destroyed mip textures and per-level uniform buffers synchronously on resize, quality toggle (`maxQuarterLevels`), or `releaseTargets()` instead of deferring destruction by 2 frames.

## Changes
- `packages/render/src/post/tonemap.ts`: resolves `#pipelineFor(opts.outputFormat)` before `beginRenderPass`, wraps pass recording in `try/finally`, and clears `#attachment.view` unconditionally on exit.
- `packages/render/src/post/pass.ts`: wraps `beginComputePass` in `try/finally` and clears transient GPU handle references on `#standaloneOpts`, `#exposureOpts`, and `#tonemapOpts` in `finally` at the end of `encodePost()`.
- `packages/render/src/post/bloom.ts`: adds a zero-allocation 2-slot deferred retirement queue (`#retireSlotsPrev`/`#retireSlotsNow`) flushed at the top of `prepare()` / `releaseTargets()` and immediately drained on `destroy()`, and wraps standalone `encode()` in `try/finally`.
- `packages/render/src/post/exposure.ts`: wraps standalone `encode()` in `try/finally`.
- `packages/render/src/post/pass.test.ts`: covers 2-frame deferred bloom retirement across `bloom: 0` and resize transitions, immediate reclamation on `destroy()`, and `try/finally` compute/render pass closure on throw.

## Verification
- `node tools/check/src/cli.ts`: PASS
- `@arcward/render` `typecheck` & `lint`: PASS
- `@arcward/render` Node `src/post/`: PASS
- `@arcward/render` Chromium WebGPU `src/post/pass.browser.test.ts`: PASS
