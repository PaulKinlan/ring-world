# Log: Fix post-merge blockers in meadow-butterflies, galactic-rift & summit-alpenglow (`Closes #3145`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/fix-3145-butterflies-rift-alpenglow` (base `02e75f69`)
- **Issue:** `#3145` (post-merge follow-up for `#3044`, `#3049`, `#3058`)

## What was fixed

1. **`packages/render/src/meadow-butterflies/` (`placement.ts`, `pass.ts`, `pass.test.ts`)**
   - Removed the per-frame `.join('|')` string cache key in `placement.ts`, replacing it with scalar ground/cell ring equality helpers (`sameGroundRing` / `sameCellRing`).
   - Pre-allocated `scratch.result` (`writeMbPackResult`) so `packMeadowButterfliesInto` performs zero per-frame result object allocations in warm or skip paths.
   - Pre-allocated `#colorAttachment`, `#depthAttachment`, and `#passDesc` on `MeadowButterfliesPass` with nested `try / finally` view clearing and 5-arg `applySharedColorViewport` on standalone fallback passes, and cleared cached view references in `destroy()`.
   - Added unit assertions verifying `res1 === scratch.result` reuse and standalone `setViewport`/`setScissorRect` (`640x360`).

2. **`packages/render/src/galactic-rift/` (`model.ts`, `pass.ts`, `galactic-rift.wgsl`, `pass.test.ts`, `pass.browser.test.ts`)**
   - Removed `makeSkyCameraSetup()` and stored scalar sky-camera ratios directly on scratch state; pre-allocated `scratch.result` (`writeGalacticRiftResult`) to eliminate per-frame object allocations in `model.ts`.
   - Removed `lastEncodeCpuMs` and all 6 `performance.now()` calls inside `encode()` in `pass.ts`.
   - Added `!ctx.frameUniforms` skip guard, upgraded both coalesced (`sharedColorPass`) and standalone fallback `beginRenderPass` paths to 5-arg `applySharedColorViewport`, and pre-allocated cached pass descriptors with nested `try / finally` view clearing and `destroy()` cleanup.
   - Normalized non-repo habitat wording in `galactic-rift.wgsl` (`Open rings`).
   - Added standalone `setViewport`/`setScissorRect` (`640x360`) and `frameUniforms` guard tests in `pass.test.ts`, and updated `pass.browser.test.ts` CPU budget measurement to use `@arcward/perfkit` (`measureBudget`).

3. **`packages/render/src/summit-alpenglow/` (`placement.ts`, `pass.ts`, `pass.test.ts`)**
   - Added `mixHashU32(h0, salt)` across all 6 summit instance attributes in `placement.ts` so every attribute draws independent 24-bit PRNG spread instead of overlapping shifted slices of `h0`.
   - Upgraded coalesced and standalone `beginRenderPass` branches in `pass.ts` to 5-arg `applySharedColorViewport` with pre-allocated cached pass descriptors cleared in nested `try / finally` blocks and `destroy()`.
   - Added unit tests in `pass.test.ts` verifying standalone `640x360` viewport setup and 24-bit per-summit uniqueness/decorrelation across 24 seeds (`1152` summits).

## Verification & measurements

All checks run cleanly after final edits (`0` skips, `0` `#8544` IP hits):

- **Biome:** `pnpm exec biome check --write` on `packages/render/src/{meadow-butterflies,galactic-rift,summit-alpenglow}` + log -> `0` warnings/errors
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` -> `0` errors
- **Node unit tests (`3/3` files, `20/20` tests):**
  - `meadow-butterflies/pass.test.ts`: `6/6` PASS (`cpu.meadow-butterflies warm pack: 0.0428 ms raw / 0.0428 ms norm`)
  - `galactic-rift/pass.test.ts`: `6/6` PASS (`packGalacticRiftInto normalised=63125.0 ns/frame (0.06312 ms)`, budget `0.05 ms` / 10x CI cap `0.5 ms`)
  - `summit-alpenglow/pass.test.ts`: `8/8` PASS (`warm CPU packSummitAlpenglowInto: normalised=0.0233 ms/frame`, budget `0.15 ms` / 10x guard `1.5 ms`)
- **Repo static guards (`node tools/check/src/cli.ts`):** PASS (`16/16` checks)
- **Web production build (`pnpm --filter @arcward/web build`):** PASS
- **Apple Metal 3 `chromium-isolated` GPU suite (`f16=true, sw=false`, `4/4` files, `9/9` tests in `2.70s`):**
  - `meadow-butterflies/pass.browser.test.ts`: `3/3` PASS (`drawn=144, calls=1: p50=0.0461 ms p95=0.1088 ms (n=16)`)
  - `galactic-rift/pass.browser.test.ts`: `2/2` PASS (`raw=0.0850 ms, norm=0.0850 ms`)
  - `summit-alpenglow/pass.browser.test.ts`: `3/3` PASS (`normalised=0.105 ms, summits=48, cacheHit=true, probes=0, cap=2.5 ms`)
  - `wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS
