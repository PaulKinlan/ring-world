# 2026-12-09 — Fix ResolvePass parallel pipeline init, beginRenderPass view leak, #written cache safety, and WGSL texture bounds (#1528)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** #1528
- **Branch:** `antigravity/fix-1528-resolve-lifecycle-bounds`

## What changed
- `packages/render/src/resolve/pass.ts`:
  - Floored `outW`/`outH` to positive integers (`Math.floor`).
  - Updated `this.#written` uniform cache only *after* `device.queue.writeBuffer(...)` succeeds so a transient upload error does not permanently desync the cache.
  - Moved `this.#color.view = out` and `beginRenderPass(this.#desc)` (and `beginComputePass`) inside `try/finally` calling `pass?.end()` and clearing `#color.view = undefined` unconditionally.
- `packages/render/src/resolve/resolve.wgsl`:
  - Clamped still-pixel `textureLoad(historyTex, ...)` and `textureLoad(motionTex, ...)` coordinates against their own `max(textureDimensions(...), 1) - 1`, and guarded `sceneColor` dimensions in `fsResolve` & `fsUpscale` with `max(..., 1)`.
- `packages/render/src/resolve/resolve-compute.wgsl`:
  - Bounded `outDim` in both `csResolve` and `csUpscale` by `min(..., vec2<i32>(textureDimensions(historyOut)))` to prevent OOB `textureStore`, and clamped `motionTex` loads against `textureDimensions(motionTex)`.
- `packages/render/src/resolve/pass.test.ts`:
  - Added regression tests covering `#written` retry after `writeBuffer` throw, floored `outputWidth`/`outputHeight`, `#color.view` cleanup on `beginRenderPass` throw, and WGSL bounds guards.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `@arcward/render` `typecheck` (`tsc --noEmit`) & `lint` (`biome check .`, 428 files): PASS (0 errors)
- `@arcward/render` Node (`src/resolve/`): 4/4 files, 50/50 tests PASS (`2.16 s`)
- `@arcward/render` Chromium WebGPU (`src/resolve/pass.browser.test.ts`): 1/1 file, 13/13 tests PASS (`1.11 s`)
