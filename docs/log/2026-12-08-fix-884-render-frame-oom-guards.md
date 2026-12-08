# Fix #884 — render/frame OOM target cleanup and view circumference guards

- **Date:** 2026-12-08
- **Author:** `[antigravity hydrogen-l-tf-xhigh]` (`player-controller`)
- **Issue:** Closes #884 (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-884-render-frame-oom-guards` (branched from `origin/main@a317930`)

## What changed

1. `packages/render/src/frame/hifi-targets.ts`:
   - Extracted `ensureSingleSlot()` and converted double-target, single-target, and `#depthCopy` allocations in `HifiTargets.ensure()` to create replacement texture(s) + view(s) into locals first with `try/catch` cleanup on partial failure, only destroying old textures and updating `slot` / `ext` / `this.frame` once all allocations succeed. `memoryBreakdown()` / `extentOf()` no longer count failed allocations or point to destroyed handles.
2. `packages/render/src/frame/targets.ts`:
   - Made `SceneTargets.ensure()` allocate replacement `color`, `depth`, `colorView`, and `depthView` atomically with `try/catch` cleanup before destroying prior targets or updating `this.width` / `this.height`, and tightened the fast-path guard to require all four handles non-null.
3. `packages/render/src/frame/output.ts`:
   - Updated `TextureOutput.current()` to allocate the replacement texture before destroying the previous texture so an OOM failure never leaves `this.#texture` pointing to a destroyed `GPUTexture`.
4. `packages/render/src/frame/view.ts`:
   - Guarded `deltaAlong()`, `interpolateView()`, and `ringFraction()` against `circumferenceM <= 0`, non-finite `circumferenceM`, and non-finite positions (`prevTs0`/`prevS`/`ts0`/`s`/`prevU`/`u`/`prevH`/`h`) matching `updateOrigin()`.
5. `packages/render/src/frame/hifi-targets.test.ts` & `packages/render/src/frame/view.test.ts`:
   - Added pure-Node TDD regression tests covering OOM partial allocation cleanup, resize OOM preservation across `HifiTargets` / `SceneTargets` / `TextureOutput`, and non-positive/non-finite `view.ts` inputs.

## Checks

- `@arcward/render` Node suite (`pnpm --filter @arcward/render exec vitest run --project node`): `86/86` files, `520/520` tests passed in `3.63 s`.
- `@arcward/render` Chromium WebGPU `src/frame/*.browser.test.ts`: `5/5` files (`capture`, `worker-light`, `renderer`, `hifi`, `worker`), `16/16` tests passed in `6.57 s` on Apple Metal 3.
- `node tools/check/src/cli.ts`: passed.
- `pnpm turbo run typecheck lint --force`: `50/50` tasks passed in `3.492 s`.
