# 2026-12-09 — Clamp ToneMap textureLoad, guard render pass in try/finally, and clear view refs (#1308)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** `#1308`
- **Branch:** `antigravity/fix-1308-frame-tonemap-targets`

## Root Causes
1. `packages/render/src/frame/tonemap.ts`: `TONEMAP_WGSL` loaded `textureLoad(scene, vec2<i32>(pos.xy), 0)` without clamping against `textureDimensions(scene)`, and `ToneMap.encode()` lacked `try/finally` around `beginRenderPass` and retained `this.#attachment.view = canvas` across frames.
2. `packages/render/src/frame/targets.ts`: `SceneTargets.destroy()` destroyed `this.color`/`this.depth` without clearing `#colorAttachment.view` and `#depthAttachment.view` on `this.clear`.

## Changes
- `packages/render/src/frame/tonemap.ts`: clamped `textureLoad(scene, px, 0)` against `max(vec2<i32>(textureDimensions(scene)) - vec2<i32>(1), vec2<i32>(0))`, wrapped `beginRenderPass` in `try/finally`, and cleared `#attachment.view` unconditionally on exit.
- `packages/render/src/frame/targets.ts`: cleared `#colorAttachment.view` and `#depthAttachment.view` in `SceneTargets.destroy()`.
- `packages/render/src/frame/hifi-targets.test.ts`: added unit tests for `ToneMap` clamping, `try/finally` render-pass closure on throw, swapchain view clearing, and `SceneTargets.destroy()` attachment cleanup.

## Verification
- `node tools/check/src/cli.ts`: PASS
- `@arcward/render` `typecheck` & `lint`: PASS
- `@arcward/render` Node `src/frame/`: PASS
- `@arcward/render` Chromium WebGPU `src/frame/{renderer,hifi}.browser.test.ts`: PASS
