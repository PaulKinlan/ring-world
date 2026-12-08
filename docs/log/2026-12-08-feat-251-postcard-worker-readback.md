# 2026-12-08 — One-shot true `2×` render-worker postcard capture (`Closes #251`, PR 2 of 2)

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/feat-251-postcard-worker-readback` (consumes additive `contract` `PR #591` and PR 1 `PR #582`)
- **Tracking:** `Closes #251`

## What changed

- **`packages/render/src/frame/capture.ts` & `capture.test.ts`**: pure zero-DOM helpers (`DEFAULT_CAPTURE_MAX_DIM = 4096`, `computeCaptureDimensions` clamping against both `maxDim` and `maxTextureDimension2D` while preserving aspect ratio, 256-byte `alignedBytesPerRow`, and `unpackReadbackRows` handling padded rows plus `bgra8unorm -> rgba8unorm` swizzling).
- **`packages/render/src/frame/output.ts`**: additive optional 4th constructor parameter `format: GPUTextureFormat = 'rgba8unorm'` on `TextureOutput` so transient readback targets match the live swapchain format with zero pipeline recompilation.
- **`packages/render/src/frame/renderer.ts` & `capture.browser.test.ts`**: adds `Renderer.captureOneShot({ scale, maxDim })` guarded by `#capturing`, temporarily rendering a single unobstructed frame into a transient `TextureOutput` (with `#pendingHistoryReset` before and after whenever dimensions change so TAA history never blends mismatched sizes), copying via a one-shot post-tonemap hook into a `MAP_READ` staging buffer, synchronously restoring `#out` before `await mapAsync` so live `1×` canvas presentation resumes immediately with zero flicker and zero persistent swapchain `COPY_SRC`, and cleaning up all GPU resources in `finally`.
- **`packages/render/src/worker.ts`**: handles `captureFrame` via `r.captureOneShot(...)` and replies with `capturedFrame`, transferring the tightly packed RGBA8 `ArrayBuffer` zero-copy (`TransferItem[]`) or returning `{ width: 0, height: 0, rgba: null, error }` on failure.
- **`apps/web/src/postcard/worker-capture.ts` & `worker-capture.test.ts`**: cancellable `createWorkerFrameCapture(render)` client correlating requests by `id`, validating non-null `rgba` and exact `width * height * 4` byte length, converting via `ImageData` -> `createImageBitmap`, and rejecting pending calls cleanly on `dispose()` or timeout.
- **`apps/web/src/postcard/{capture,overlay,boot,postcard.browser.test}.ts`**: wires `createWorkerFrameCapture(app.render)` into `attachPostcardCapture` with `nativeScaleCapture: true` and automatic fallback to `captureStream()` if the worker readback errors, updates the UI toggle copy to `Render at 2× quality` (`2× GPU`), draws `nativeScale === scale` outputs `1:1` (never double-scaling `2×` renders to `4×`), and records `nativeScale` in `obs.event('ui.postcard.captured')`.

## Verification (Apple Metal 3)

- `biome check` across all touched render and web files — 0 errors, 0 warnings.
- `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/web typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/web build` — PASS (`375 ms`, lazy `boot-*.js` chunk).
- Node Vitest: `@arcward/render` `src/frame/capture.test.ts` **1/1 (`3/3 PASS`, `2 ms`)**; `@arcward/web` `src/postcard/` **2/2 (`8/8 PASS`, `135 ms`: `compose.test.ts` 6/6, `worker-capture.test.ts` 2/2)**.
- Headless Chromium Metal 3 Vitest:
  - `@arcward/render` `src/frame/capture.browser.test.ts` — **1/1 (`2/2 PASS`, `29 ms`)** (`1×` `160×90`, `2×` `320×180`, `maxDim: 200` `200×113`, live output target restored immediately to `160×90`, concurrent capture rejected cleanly).
  - `@arcward/render` `src/frame/renderer.browser.test.ts` — **1/1 (`6/6 PASS`, `172 ms`)** (golden `28/9216`, seam vs far `0/9216`, CPU `0.014 ms`).
  - `@arcward/web` `src/postcard/postcard.browser.test.ts` — **1/1 (`6/6 PASS`, `98 ms`)** (incl. `nativeScale: 2` composited `1:1` without doubling to `4×` and post-`#667` dispose/ring-switch guards).
- Live WebGPU E2E (`apps/web/dist`, `/r/amber-hollow?t=0.45&flags=postcard&telemetry=off`, `1280×720` viewport, `Render at 2× quality` / `2× GPU` checked, visually inspected): downloaded unobstructed **`2560×1440`** **`arcward-amber-hollow-10-48.png`** (**`1,200,384 bytes`**, upper-75% luminance `mean = 205.7`, `std = 14.1`), toast `"Postcard saved · Link copied"`, live canvas stayed healthy with **`0` console errors** and **`0` page errors**.
