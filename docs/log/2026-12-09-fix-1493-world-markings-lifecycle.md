# 2026-12-09 — Fix WorldMarkingsPass shadow flush, prepassRan stale normalRoughness, view cleanup, and WGSL texture dim guards (#1493)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** #1493
- **Branch:** `antigravity/fix-1493-world-markings-lifecycle`

## What changed
- `packages/render/src/world-markings/pass.ts`:
  - Called `this.#shadows.flush()` before `pass.setBindGroup(1, this.#shadows.bindGroup)`.
  - Gated `targets.views.normalRoughness` on `hifiCtx.prepassRan !== false` so skipped-prepass frames fall back cleanly instead of binding stale prior-frame normals.
  - Moved `this.#colorAttachment.view = ctx.colorView` and `beginRenderPass(this.#passDesc)` inside `try/finally` calling `pass?.end()` and clearing `#colorAttachment.view = undefined`.
- `packages/render/src/world-markings/decal.wgsl`:
  - Guarded `depthTex` (`dims.x <= 0 || dims.y <= 0`) and `normalRoughTex` (`nrDims.x > 0 && nrDims.y > 0`) dimensions with `max(... - 1, 0)` clamping (falling back to `reconstructDepthNormal` when `nrDims <= 0`).
- `packages/render/src/world-markings/pass.test.ts`:
  - Added regression tests covering `ShadowResources.flush()`, `prepassRan === false` fallback, `#colorAttachment.view` cleanup on `beginRenderPass` throw, and WGSL dimension guards.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models`)
- `@arcward/render` `typecheck` (`tsc --noEmit`) & `lint` (`biome check .`, 428 files): PASS (0 errors)
- `@arcward/render` Node (`src/world-markings/`): 2/2 files, 9/9 tests PASS (`326 ms`)
- `@arcward/render` Chromium WebGPU (`src/world-markings/pass.browser.test.ts`): 1/1 file, 2/2 tests PASS (`573 ms`; `1920x1080 hifi p50=0.096ms p95=0.419ms`, `0` validation errors)
