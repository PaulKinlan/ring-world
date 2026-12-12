# Log: Next-Gen `Renderer` Frame Plumbing (`HiZPyramid` + `reactiveView` + `rcasSharpness`, `#5376`)

- **Date:** 2026-12-12
- **Refs:** `#5376`, `#5374`
- **Branch:** `antigravity/feat-5376-frame-nextgen-plumbing`

## Summary of Changes

Wired opt-in next-gen GPU plumbing (`#5520` `HiZPyramid` and `#5536` TAAU `reactiveView` + `rcasSharpness`) into `Renderer` strictly inside `packages/render/src/frame/**` (`100%` disjoint from `passes-lazy.ts`, `trees/`, `groundcover/`, `water/`, `atmosphere-hifi/`, and `apps/web/**`):

1. **[`packages/render/src/frame/nextgen-hooks.ts`](../../packages/render/src/frame/nextgen-hooks.ts)** (`322` LOC `<= 600`):
   - Exports `NextGenFrameContext`, `NextGenFramePlumbing`, `HiZPyramidSnapshot`, `HiZPyramidTargetPass`, `ReactiveMaskTargetPass`, `RcasPostTargetPass`, `NextGenRendererOptions`, and `createInitialFrameContext`.
   - When `hizOcclusion` is enabled, lazily owns a `HiZPyramid` (`createHiZPyramid`), flushes any active pass coalescer and encodes conservative reversed-Z `min` mips immediately after `PASS_ORDER.prepass` completes when `depthView` is present, exposes reusable `ctx.hizPyramid`, and updates `setHiZPyramid()` targets (`0` allocations per steady-state frame).
   - When `reactiveMask` is enabled, allocates/resizes an internal-resolution `r8unorm` reactive mask target via `createReactiveMaskTarget`, clears it to `0` at frame start, exposes `ctx.reactiveView`, and binds `ResolvePass.setReactiveMaskView`.
   - When `rcasSharpness` is configured, clamps `[0, 1]` via `clampRcasSharpness` and forwards to `PostPass.setRcasSharpness` without overriding standalone `PostPass` instances when `Renderer` has no `rcasSharpness` configured.
   - Zero GPU textures, pipelines, or clear passes when disabled (`default`: `hizOcclusion: false`, `reactiveMask: false`, `rcasSharpness` unset).
2. **[`packages/render/src/frame/renderer.ts`](../../packages/render/src/frame/renderer.ts)** (kept strictly within `<= 1867` frozen cap):
   - Extends `RendererOptions` with `NextGenRendererOptions`, exposes `nextGen`, `setHiZOcclusion`, `setReactiveMask`, and `setRcasSharpness`, and invokes `prepareFrame`, `afterPass`, `finishFrame`, `applyToPasses`, and `teardown`.
3. **Tests:**
   - Added [`nextgen-hooks.test.ts`](../../packages/render/src/frame/nextgen-hooks.test.ts) (Node unit tests verifying zero allocations when off, Hi-Z post-prepass encoding, reactive-mask `r8unorm` clear/resize, RCAS propagation/clamping, and clean teardown).
   - Added [`nextgen-hooks.browser.test.ts`](../../packages/render/src/frame/nextgen-hooks.browser.test.ts) (Apple Metal 3 `Renderer` WebGPU end-to-end integration test with `Prepass -> HiZPyramid -> consumer` + `reactiveView -> ResolvePass` + `rcasSharpness -> PostPass`, dynamic resize, runtime disable, and zero validation errors).

## Verification

- **Part-1 off-GPU check (`10d151b9f`):** `TURBO_FORCE=true pnpm check --strict --browser=none` passed in `56 s` (`21/21` repo checks in `7.3 s`; `7/7` uncached Turbo tasks: `@arcward/render` `1270` lint / `334/334` files `2408/2408` Node tests, `@arcward/web` `1415` lint / `378/378` files `2320/2320` Node tests + `build`, `bundle-budget: passed`).
- **Metal 3 WebGPU targeted verification (`[chromium-slot]`):** `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/nextgen-hooks.browser.test.ts src/frame/hifi.browser.test.ts src/frame/renderer.browser.test.ts` passed **`3/3` files (`14/14` tests) in `1.51 s`** (`nextgen-hooks.browser.test.ts` `1/1` in `82 ms`: `256x128` -> `mip0 128x64 mipCount 8` -> `resize(320, 160, 1)` -> `mip0 160x80 mipCount 8` -> runtime disable cleans `ctx.hizPyramid`/`ctx.reactiveView`/`ResolvePass`/`PostPass` with `popErrorScope() === null` and `0` GPU errors; `renderer.browser.test.ts` `9/9`; `hifi.browser.test.ts` `4/4`).
- **Part-2 full uncached strict check (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`):** run on final commit and recorded in PR comment.
