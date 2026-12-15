# 2026-12-15 — Repair Chrome HTML-in-Canvas `2d-bitmap-bridge` worker capture (`#6604`, Refs `#5374`)

- **Author:** `[antigravity render-post]`
- **Issue:** `#6604` (Refs `#5374`)
- **Branch:** `antigravity/fix-html-in-canvas-bridge`

## Root Cause

During the Chrome Capabilities & Modern Web Platform audit on `origin/main@8b5361dd9`, both graduated 3D `world-screens` (`packages/ui/src/world-screens/html-in-canvas.ts`, `apps/web/src/world-screens/boot.ts`) and opt-in `?flags=glass-hud` (`apps/web/src/glass-hud/{surface-host,controller}.ts`) failed to render HTML into WebGPU worker textures on real Chrome HTML-in-Canvas (`layoutsubtree` / `content="drawable"`, 2D `drawElementImage`, WebGPU `copyElementImageToTexture`):

1. `probeWorldScreenSupport` returned early with `workerCapable: false` (`webgpu-direct`) whenever `GPUQueue.prototype.copyElementImageToTexture` / `drawElementImageToTexture` existed without speculative `canvas.captureElementImage`, shadowing the `2d-bitmap-bridge` branch even when 2D `drawElementImage` and `createImageBitmap` were available.
2. `createBitmapFromScratchCanvas` called `new OffscreenCanvas().getContext('2d').drawElementImage(sourceEl, ...)` (invalid under Chrome's HTML-in-Canvas spec, which requires `sourceEl` to be a direct child of an `HTMLCanvasElement` with `layoutsubtree` / `content="drawable"`) and its `<canvas>` fallback returned `null` without calling `createImageBitmap`.
3. `apps/web/src/world-screens/boot.ts` and `apps/web/src/glass-hud/surface-host.ts` eagerly called `transferControlToOffscreen()` on host canvases (invalidating 2D context creation), and `glass-hud`'s `capturePanelToPort` unconditionally failed with `'missing-captureElementImage'` whenever `captureElementImage` was absent — even though both `packages/ui/src/world-screens/worker.ts` (`uploadWorldScreenFrame`) and `apps/web/src/glass-hud/render-bridge.ts` already support `{ kind: 'bitmap', bitmap }` via `queue.copyExternalImageToTexture`.

## Changes

- **`packages/ui/src/world-screens/html-in-canvas.ts`:**
  - Updated `probeWorldScreenSupport` to prioritize `webgpu-element-image` (`webGpuMethod && canCapture`), then worker-capable `2d-bitmap-bridge` (`has2d && createImageBitmap`, `workerCapable: true`), then `webgpu-direct`, then non-worker `2d-bitmap-bridge`.
  - Replaced broken `createBitmapFromScratchCanvas` with a real main-thread `<canvas content="drawable" layoutsubtree>` 2D host holding `hostContainer` as a direct `drawable` child, painting via `ctx.drawElementImage(...)`, snapshotting via non-overlapping async `createImageBitmap(paintCanvas)` (coalescing concurrent `paint` events), delivering transferable `{ kind: 'bitmap', bitmap }` frames to `captureFrame()`, closing unclaimed/in-flight bitmaps on dispose/error, and removing dedicated host canvases cleanly on `dispose()`.
- **`apps/web/src/world-screens/boot.ts`:**
  - Updated `createWorkerHostCanvas` to set both `content="drawable"` and `layoutsubtree=""`, keep a live non-transferred 2D host canvas for `2d-bitmap-bridge` (skipping `transferControlToOffscreen` / `initHostCanvas`), and close transfer frames cleanly if `postMessage` drops or fails.
- **`apps/web/src/glass-hud/bitmap-bridge.ts`, `surface-host.ts`, `controller.ts`:**
  - Added `createGlassHud2dBitmapBridge` to render sanitized visual mirrors (`aria-hidden="true"`, `inert`, stripped `id`/`name`/`for`/`data-panel`/`tabindex`/`data-aw-glass-hud-composited`, transparent backdrop) as direct `drawable` children of a hidden non-transferred `<canvas content="drawable" layoutsubtree>` host, snapshot via serialized non-overlapping `createImageBitmap`, transfer `{ kind: 'bitmap', bitmap }` over `renderPort` into `attachGlassHudRenderBridge` (`copyExternalImageToTexture`), and cancel/close in-flight bitmaps on `dispose()`, Clean View, `forced-colors`, ring swap, or runtime error.
  - Updated `resolveSurfaceSupport` and `createWorkerHostCanvas` so a WebGPU/offscreen-transferred main game canvas (`getContext('2d')` throws) automatically falls through to a dedicated non-transferred 2D host canvas on `2d-bitmap-bridge`, while preserving 100% clean DOM fallback on Safari/Firefox/headless browsers.
- **Unit tests:** Added targeted Node tests in `packages/ui/src/world-screens/world-screens.test.ts`, `apps/web/src/world-screens/atlas/atlas.test.ts`, and `apps/web/src/glass-hud/glass-hud.test.ts` covering Chrome probe selection, non-overlapping `ImageBitmap` capture & worker upload, in-flight disposal & runtime failure fallback, and Safari/Firefox clean DOM fallback.

## Verification

- Stage 1 (`--browser=none`, `0` Chromium): pending run.
- Stage 2 (full `pnpm check --strict` with browser suites): pending `[chromium-slot]`.
