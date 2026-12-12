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

- **Part-1 off-GPU check (`TURBO_FORCE=true pnpm check --strict --browser=none`):** pending below.
- **Part-2 Metal 3 WebGPU verification (`[chromium-slot]`):** queued after Part-1.
