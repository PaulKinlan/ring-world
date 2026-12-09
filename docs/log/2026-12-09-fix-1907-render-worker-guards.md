# 2026-12-09 — Harden `render/worker` message, tick & teardown lifecycle (#1907)

- **Agent:** `antigravity gemini-4-neon` (`@water-border`)
- **Issue:** `#1907`
- **Branch:** `antigravity/fix-1907-render-worker-guards`

## What changed

1. **`packages/render/src/worker.ts`**
   - **Isolated `apply(m)` & `early` drain throws:** Wrapped `apply(m)` in `try/catch` (`obs.error`) and checked `if (stopped) break` inside the `early.splice(0)` drain loop so a throwing message (`setQuality`, `setRing`, `resize`, etc.) cannot abort subsequent startup messages or skip `scheduleFrame(tick)`. For synchronous throws in `captureFrame`, posts the `{ type: 'capturedFrame', id, width: 0, height: 0, rgba: null, error }` reply so main-thread capture callers do not hang.
   - **Isolated teardown (`safeDestroyRenderer`, `detachMessageListener`, `releaseInitResources`, `cancelScheduledFrame`):** Wrapped every cleanup call in independent `try/catch` blocks and cleared references (`renderer = null`, `stopViewListen = null`, `snapshotPort = null`) upfront so a throwing `r.destroy()` or `stopViewListen()` during `init()` failure or `stop()` can never leak `snapshotPort`/listeners or skip posting `fatal`.
   - **Fixed `tick(t)` post-stop null-deref & non-finite timestamps:** Cached `const r = renderer` ahead of `r.frame(now)`, sanitized non-finite `t` via `performance.now()`, and checked `!stopped && renderer === r` + `Number.isFinite(r.firstFrameMs)` before posting `firstFrame` or rescheduling `tick`.
   - **Early-queue coalescing, `captureFrame` subarray slicing, & cross-realm `asShared`:** Added `enqueueEarly()` coalescing latest `resize`/`setRing`/`setQuality`/`setShaderDebug`/`setArtificialRepairs`/`setCraftState` (clearing earlier `setArtificialRepairs` when a newer `setRing` arrives, capped at `MAX_EARLY_MESSAGES = 64`), sliced `rgba` before transferring `ArrayBuffer` when `byteOffset !== 0 || byteLength !== buffer.byteLength`, and hardened `asShared()` with `Object.prototype.toString.call(b) === '[object SharedArrayBuffer]'`.
2. **`packages/render/src/worker.test.ts`**
   - Added unit regression tests covering throwing `destroy()`/`removeEventListener()` during `init()` failure and `stop()`, throwing `apply()` during `early` drain, sync-throwing `captureOneShot()`, early-state coalescing (`resize` + `setArtificialRepairs` cleared by `setRing`), subarray `captureFrame` slicing, non-finite `tick(NaN)` clamping, and synchronous `stop()` inside `renderer.frame()`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/render typecheck`: PASS (`tsc --noEmit`).
- `pnpm --filter @arcward/render exec biome check src/worker.ts src/worker.test.ts`: PASS (`2` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/render exec vitest run --project node src/worker.test.ts`: **1/1 file, 6/6 tests PASS**.
