# 2026-12-14 — `#6193` (`fix-6193-swap-texture-lifetime`)

- **Issue:** `#6193` (`web/mobile laptop parity sometimes captures invalid GPU texture in tonemap pass`)
- **Failure symptom:** During `apps/web/src/mobile/integration.browser.test.ts` laptop comparison (`1280x720`, mouse), WebGPU sometimes captured:
  1. `Invalid Texture on CreateView`
  2. `Invalid TextureView at colorAttachments[0] of tonemap`
  3. `Invalid CommandBuffer on submit`

## Session Log

- Claimed `#6193` on branch `antigravity/fix-6193-swap-texture-lifetime` (pre-rewrite draft `#6196`, merged onto rewritten `origin/main` at `3be9e4b4`).
- Investigated swap-texture lifetime across `packages/render/src/frame/` and `apps/web/src/app.ts`.

## Root Cause

1. **`CanvasOutput.resize` & `current` (`packages/render/src/frame/output.ts`):** `resize()` unconditionally assigned `this.#canvas.width` and `this.#canvas.height` even when unchanged or after `destroy()` (`unconfigure()`), resetting Chromium's `OffscreenCanvas` drawing buffer and invalidating the current swapchain texture without checking whether `getConfiguration()` stayed intact. `current()` also called `getCurrentTexture()` without checking `#destroyed`, `#configured`, zero-extent canvas bounds, or invalid/0-sized textures.
2. **`Renderer.frame` & `Renderer.resize` (`packages/render/src/frame/renderer.ts`):** `frame()` did not guard `#destroyed` at entry, did not pre-acquire a validated swapchain texture before creating the command encoder, and called `out.current()` late inside `runFallback` / `beginPostPassContext` — encoding a `tonemap` render pass and calling `device.queue.submit()` even when the acquired swapchain texture was unconfigured, `0x0`, or destroyed. `resize()` also forwarded no-op and post-`destroy()` resizes to `out.resize()`.
3. **Boot `OffscreenCanvas` sizing (`apps/web/src/app.ts`):** `opts.canvas.transferControlToOffscreen()` ran before applying the already-computed `backingSize`, causing an initial `300x150` -> target-size swapchain resize churn right as the render worker started its first frames.

## Changes

- `packages/render/src/frame/output.ts`: Added optional `acquireCurrent()` on `Output`, `#configured` / `#destroyed` state tracking, `#ensureConfigured()`, no-op width/height write suppression + post-destroy guards in `CanvasOutput`, and `#destroyed` guard + `acquireCurrent()` in `TextureOutput`.
- `packages/render/src/frame/renderer.ts`: Guarded `Renderer.resize()` against `#destroyed` and no-op dimension writes; guarded `Renderer.frame()` against `#destroyed` and acquired the frame swapchain texture via `acquireCurrent()` before creating a `GPUCommandEncoder`, skipping frame submission cleanly when no valid drawable texture exists.
- `apps/web/src/app.ts`: Synced `opts.canvas.width`/`height` to `backingSize` (when `> 0` and different) before `transferControlToOffscreen()`.
- `packages/render/src/hdr/output.test.ts` & `packages/render/src/frame/renderer.test.ts`: Added unit regression coverage for `0x0` canvas, dropped configuration, `getCurrentTexture()` throw/invalid texture, no-op resize, and post-`destroy()` lifecycle transitions.

## Checks

- Stage 1 (`--browser=none`): passed `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` (pre-rewrite `4b0b76e83` in 33 s; rewritten `d09051e6` in 100 s, `@arcward/web:test:node` 454/454 files / 2704/2704 tests, `0` Chromium processes).
- Stage 2 (Metal 3 browser + full `--strict`): `apps/web/src/mobile/integration.browser.test.ts` passed `3/3` in `12.22 s` (phone controls + `a laptop is unchanged (1280x720, mouse)` with zero WebGPU validation errors); full exact-head `pnpm check --strict` receipt posted on `PR #6230`.
