# 2026-12-15 — Fix 1-frame `post.tonemap` `[Invalid Texture]` GPUValidationError on DPR/resize transitions (`#6516`)

**Issue:** `#6516` (Refs `#6193`, `#5609`)
**Role:** `[antigravity worker]`
**Branch:** `antigravity/fix-render-swapchain-dpr-resize`

## Context

Live production telemetry on build `611a73b3e91f` (08:08 UTC, mobile `img-tec` session `5c2d13e5`) recorded a single-frame cascade of 3 uncaptured WebGPU validation errors across a `quality.scale` `1.5 -> 0.8` DPR step (`ow=1297, oh=582 -> ow=798, oh=358`):

1. `[Invalid Texture] is invalid due to a previous error. - While calling [Invalid Texture].CreateView([TextureViewDescriptor]).`
2. `[Invalid TextureView] is invalid due to a previous error. - While validating colorAttachments[0]. - While encoding BeginRenderPass("post.tonemap").`
3. `[Invalid CommandBuffer] is invalid due to a previous error. - While calling [Queue].Submit([[Invalid CommandBuffer]]).`

## Root Cause

1. When `CanvasOutput.resize(w, h)` updates `canvas.width` / `canvas.height` on an already-configured `OffscreenCanvas`, `#ensureConfigured()` checked `context.getConfiguration()` and returned without reconfiguring if the stale configuration remained truthy.
2. `CanvasOutput.acquireCurrent()` checked `tw <= 0 || th <= 0`, allowing stale-dimension swapchain textures (`tw !== canvas.width || th !== canvas.height`) to pass into `Renderer.frame()`.
3. On mobile drivers (`img-tec`) where `getCurrentTexture()` returns an invalid swapchain `GPUTexture` during the resize transition frame, `beginPostPassContext` / `encodeFallbackToneMap` called `texture.createView()` outside a validation error scope, cascading through `post.tonemap` and `queue.submit()`.

## Changes (in progress)

- `packages/render/src/frame/output.ts`: reconfigure on dimension change, reject stale swapchain extents (`tw !== w || th !== h`) in `acquireCurrent()`, and expose `beginSwapchainGuard` / `endSwapchainGuard` for transient resize/reconfigure error recovery.
- `packages/render/src/frame/renderer.ts`: wrap frame encode/submit in `beginSwapchainGuard` / `endSwapchainGuard`.
- `packages/render/src/hdr/output.test.ts` & `packages/render/src/frame/renderer.test.ts`: regression tests for DPR resize dimension mismatch and `[Invalid Texture]` error recovery.

## Checks

- Pending Stage 1 (`pnpm check --strict --browser=none`).
