# 2026-12-15 — Fix 1-frame `post.tonemap` `[Invalid Texture]` GPUValidationError on DPR/resize transitions (`#6516`)

**Issue:** `#6516` (Refs `#6193`, `#5609`)
**PR:** `#6517`
**Role:** `[antigravity worker]`
**Branch:** `antigravity/fix-render-swapchain-dpr-resize`

## Context

Live production telemetry on build `611a73b3e91f` (08:08 UTC, mobile `img-tec` session `5c2d13e5`) recorded a single-frame cascade of 3 uncaptured WebGPU validation errors across a `quality.scale` `1.5 -> 0.8` DPR step (`ow=1297, oh=582 -> ow=798, oh=358`):

1. `[Invalid Texture] is invalid due to a previous error. - While calling [Invalid Texture].CreateView([TextureViewDescriptor]).`
2. `[Invalid TextureView] is invalid due to a previous error. - While validating colorAttachments[0]. - While encoding BeginRenderPass("post.tonemap").`
3. `[Invalid CommandBuffer] is invalid due to a previous error. - While calling [Queue].Submit([[Invalid CommandBuffer]]).`

## Root Cause

1. When `CanvasOutput.resize(w, h)` mutated `canvas.width` / `canvas.height` on an already-configured `OffscreenCanvas`, `#ensureConfigured()` checked `context.getConfiguration()` and returned without reconfiguring while the stale configuration object remained truthy.
2. `CanvasOutput.acquireCurrent()` only rejected `tw <= 0 || th <= 0`, allowing stale-extent swapchain textures (`tw !== canvas.width || th !== canvas.height`) to pass into `Renderer.frame()`.
3. On mobile drivers (`img-tec`) where `getCurrentTexture()` returns an invalid swapchain `GPUTexture` during the resize transition frame, `beginPostPassContext` / `encodeFallbackToneMap` called `texture.createView()` outside a validation error scope, cascading into `post.tonemap` and `queue.submit()`.

## Changes

- `packages/render/src/frame/output.ts`:
  - Arm `#resizeGuardFrames` (`2` on configure / range switch, `3` on dimension-changing `resize()` or stale swapchain texture) and clear on `destroy()`.
  - Proactively call `#applyConfiguredRange()` when `CanvasOutput.resize()` actually changes canvas width or height.
  - Reject mismatched swapchain texture dimensions (`tw !== w || th !== h`) in `CanvasOutput.acquireCurrent()`, resync via `#applyConfiguredRange()`, and skip that frame cleanly.
  - Add `beginFrameGuard(device)` / `endFrameGuard(device, guarded, isDeviceLost)` on `Output` / `CanvasOutput` to wrap frame encode+submit in a `validation` error scope strictly during post-resize/reconfigure transition frames (`0` per-frame allocation/scope overhead once settled).
  - Bound consecutive swapchain error recoveries via `#consecutiveRecoveries` (`MAX_CONSECUTIVE_SWAPCHAIN_RECOVERIES = 2`), resetting to `0` on a clean guarded frame (`popErrorScope() === null`) or dimension-changing `resize()`. Once exhausted (or for any non-swapchain error), stop re-arming and route the error through `obs.error` (`kind: 'gpu.validation'`) so persistent/non-swapchain bugs are never suppressed.
- `packages/render/src/frame/renderer.ts`:
  - Wrap encode + `queue.submit` in `out.beginFrameGuard?.(device)` / `out.endFrameGuard?.(...)` (`1866` LOC <= `1867` allowlist cap).
- `packages/render/src/hdr/output.test.ts` (`16` tests) & `packages/render/src/frame/renderer.test.ts` (`27` tests):
  - Deterministic regression coverage for `1297x582 -> 798x358` DPR resize stale-dimension skipping, `[Invalid Texture]` recovery (`0` uncaptured errors), zero-overhead steady state, non-swapchain error routing to `obs.error` without reconfiguring, and bounded recovery exhaustion.

## Checks

- Stage 1 (`--browser=none`, `0` Chromium): pending on updated commit.
- Stage 2 (browser WebGPU + `17/17` `tool-bench`): queued for `[chromium-slot]`.
