# 2026-12-08 — Fix #802: Harden `ColorPassCoalescer` (#744) & `AmbientPass`/`AmbientResources` (#771/#776) lifecycle

**Tool / model:** `antigravity gemini-4-neon`
**Issue:** `#802`
**Branch:** `antigravity/fix-coalesce-ambient-lifecycle`

## What changed

Post-merge lifecycle and exception-safety hardening for `#744` (`packages/render/src/frame/{coalesce.ts,renderer.ts}`) and `#771`/`#774`/`#776` (`packages/render/src/ambient/{pass.ts,resources.ts}`):

1. **`packages/render/src/frame/coalesce.ts` & `packages/render/src/frame/renderer.ts`**:
   - Restricted `isCoalesceableDescriptor` to require `colorView` strictly at attachment slot `0` (rejecting sparse `[null, { view: colorView }]` descriptors that break `@location(0)` consumers) and to reject descriptors specifying `maxDrawCount`.
   - Tracked host pass `pushDebugGroup`/`popDebugGroup` depth (`#debugGroupDepth`) and defensively flushed in `currentSharedPass()` if a host pass left an unclosed debug group.
   - Cleared `#sharedSlot.encoder` and `#sharedSlot.hasDepth` in `begin()`, `flush()`, and `abandon()` so ended `GPURenderPassEncoder` references are never retained across frames.
   - Added `this.#coalescer.abandon()` and cleared stale GPU references on `this.#ctx` inside `Renderer.#teardown()`.
2. **`packages/render/src/ambient/pass.ts` & `packages/render/src/ambient/resources.ts`**:
   - Switched `AmbientPass.init()` from `AmbientResources.for(device)` to `AmbientResources.acquire(device)` (inside the `try/catch` buffer cleanup block) and added `this.#resources?.release()` in `AmbientPass.destroy()` so standalone destruction frees `AmbientResources` with zero leaks and dropping lit passes cannot destroy `AmbientResources` out from under a live `AmbientPass`.
   - Called `this.#resources?.clear()` at the top of `AmbientPass.#destroyTargets()` BEFORE destroying `#historyTex[0..1]` so downstream lit passes can never bind a destroyed `ambient history` view if resize allocation throws or returns early.
   - Guarded partial-allocation OOM in `AmbientPass.#ensureTargets()` (`rawTex`/`h0`/`h1` rollback) and `AmbientResources` constructor (`#paramsBuf` rollback), and included `this.#r8StageBuf` in the laptop-downgrade target-release guard.
3. **Tests**: Added unit regression tests in `coalesce.test.ts`, `gtao.test.ts`, and `resources.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`320` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/ src/ambient/`: **11/11** files, **56/56** tests PASS (`833 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts src/ambient/pass.browser.test.ts src/ambient/wiring.browser.test.ts`: **3/3** files, **17/17** WebGPU tests PASS (`3.86 s`, `0` validation errors)
