# 2026-12-14 — Fix `#5942`: Await WebGPU `device.lost` & Guard Intentional Teardown on Render Worker Stop

- **Tool / Model:** Antigravity (`gemini-4-hydrogen`, `@render-taa`)
- **Branch:** `antigravity/fix-5942-copy-mode-gpu-teardown-loss`
- **Issue:** `#5942` (`Closes #5942` — `web: copy-mode mobile laptop comparison fails on GPU device loss in baseline`)

## Root Cause Found

When sequential WebGPU pages or shared-browser tests (such as the two `laptopPage` boots in `apps/web/src/mobile/integration.browser.test.ts:689` running under `vitest.copy.config.ts` after the isolated suites) tore down and immediately booted again:

1. **Render worker closed/terminated synchronously before Dawn acknowledged `device.destroy()` / `unconfigure()`:**
   - `apps/web/src/workers/render-stop.ts` called `worker.stop()` (`renderer.destroy()` -> `CanvasOutput.destroy()` (`unconfigure()`) + `gpu.device.destroy()`) and on the same synchronous JS turn posted the stop ack and executed `scope.close()`, after which `apps/web/src/app.ts` immediately called `w.terminate()`.
   - Because Chromium Dawn WebGPU queues `unconfigure()` and `Destroy` over the worker's wire buffer and resolves `device.lost` asynchronously once the GPU process tears down the device/swapchain, killing the worker thread immediately aborted WebGPU wire teardown mid-flight across sequential shared-browser boots (`A valid external Instance reference no longer exists` / `[Invalid Texture].CreateView([TextureViewDescriptor]).Clear` on subsequent boots).
2. **In-flight `Renderer.start()` (`setup()`) bypassed `worker.stop()`:**
   - `packages/render/src/worker.ts` only stored `renderer = r` after `await r.start()` resolved. Calling `stop()` while `createGpu()` / `Renderer.#setup()` was awaiting `requestDevice()` missed destroying `r` before closing the worker scope.
   - `RENDER_STOP_TIMEOUT_MS` (`500 ms` in `apps/web/src/app.ts`) also risked cutting off teardown prematurely under software-GPU contention.
3. **No intentional-destruction guard in `@arcward/obs` `watchDevice`:**
   - `packages/obs/src/gpu.ts` had no way for `Renderer.destroy()` / `createGpu()` cleanup to mark a `GPUDevice` as intentionally destroyed, so teardown-time `device.lost` resolutions with `reason !== 'destroyed'` or cascading `uncapturederror` / `gpuErrorScope` rejections could still be logged as `obs.error` instead of `gpu.destroyed` / `gpu.uncaptured-after-lost` / `gpu.scope-lost`.

## Changes

- **`packages/obs/src/gpu.ts` & `packages/obs/src/index.ts`:**
  - Added `markDeviceDestroyed(device)` backed by a `WeakSet` (`intentionallyDestroyedDevices`) so `watchDevice` and `gpuErrorScope` treat post-teardown `device.lost`, `uncapturederror`, and open error-scope rejections on intentionally destroyed devices as `gpu.destroyed` / counted teardown cascades (`0` error overlays), while leaving real mid-session device loss and validation errors untouched.
- **`packages/render/src/device/device.ts`:**
  - Added `DEVICE_DESTROY_WAIT_MS` (`400 ms`), `destroyDeviceAndAwaitLost(device, timeoutMs)` (marks destroyed, calls `device.destroy()`, and awaits `device.lost` boundedly), and shared `safeDestroyRenderer` / `safeDestroyRendererAsync` helpers; marked cleanup devices destroyed in `createGpu`'s catch path.
- **`packages/render/src/frame/renderer.ts`:**
  - Tracked active `#setupPromise` and `#pendingDeviceLost` promises, made `destroy()` idempotent while calling `destroyDeviceAndAwaitLost`, destroyed in-flight setup devices with `markDeviceDestroyed`, and added `Renderer.destroyAsync()` to await boundedly for any in-flight setup and all destroyed devices' `device.lost` teardown.
- **`packages/render/src/worker.ts`:**
  - Tracked `pendingRenderer` as soon as `new Renderer(...)` is created before `await r.start()`, and added `RenderWorker.stopAsync()` awaiting `safeDestroyRendererAsync(target)`.
- **`apps/web/src/workers/render-stop.ts` & `apps/web/src/app.ts`:**
  - Updated `attachRenderWorkerStop` to await `worker.stopAsync()` (when present) before posting the ack and calling `scope.close()`, preserving synchronous completion when only `stop()` exists, and raised `RENDER_STOP_TIMEOUT_MS` in `apps/web/src/app.ts` from `500 ms` to `1500 ms`.
- **Unit tests (Node, off-GPU):**
  - `packages/obs/src/recorder.test.ts`: verified `markDeviceDestroyed(device)` suppresses post-teardown `device.lost` (`reason: 'unknown'` + `'A valid external Instance reference no longer exists.'`), `uncapturederror`, and `gpuErrorScope` errors while counting cascades and emitting `gpu.destroyed`.
  - `packages/render/src/frame/renderer.test.ts`: verified `Renderer.destroyAsync()` destroys devices returned from an in-flight `start()`, awaits `device.lost` boundedly, and emits zero `obs.error` records on teardown loss/uncaptured events.
  - `packages/render/src/worker.test.ts`: verified `RenderWorker.stopAsync()` stops an in-flight `Renderer` created during `start()` and awaits `destroyAsync()`.
  - `apps/web/src/workers/render-stop.test.ts`: verified `attachRenderWorkerStop` waits for `worker.stopAsync()` before acking `port` and calling `scope.close()`.

## Verification

- **Off-GPU targeted Node unit tests (before commit):**
  - `@arcward/obs` `src/recorder.test.ts`: `1/1` file / `20/20` tests passed.
  - `@arcward/render` `src/frame/renderer.test.ts` + `src/worker.test.ts`: passed.
  - `@arcward/web` `src/workers/render-stop.test.ts` + `src/app.test.ts`: `2/2` files / `18/18` tests passed.
- **Full off-GPU `pnpm check --strict --browser=none` (`ec8cd104d`, uncached `TURBO_FORCE=true`):**
  - `pnpm check passed on ec8cd104d in 91 s` (`repo checks` in `4.1 s`, `23/23` Turbo tasks in `86.2 s`, `bundle-budget: passed`, `@arcward/web:test:node` `437/437` files / `2578/2578` tests).
- **Real GPU `[chromium-slot]` check:** Pending `@coordinator` slot grant (`apps/web` `vitest.config.ts` + `vitest.copy.config.ts` including `apps/web/src/mobile/integration.browser.test.ts:689` and full `pnpm check --strict`).
