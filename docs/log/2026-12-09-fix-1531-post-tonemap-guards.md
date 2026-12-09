# 2026-12-09 — Guard WGSL `pow(0)` UB, 1:1 `textureLoad` bounds, and `beginRenderPass` view cleanup in `PostToneMapStage` (`#1531`)

- **Tool / model:** `antigravity gemini-4-neon`
- **Issue:** `#1531` (`found`, `bug`)
- **Branch:** `antigravity/fix-1531-post-tonemap-guards`

## What changed

1. **`packages/render/src/post/tonemap.wgsl`:**
   - Clamps the `pow()` base in `linearToSrgb()` to `max(x, vec3<f32>(0.0031308))` so WGSL's eager `select()` never evaluates `pow(0.0, 1.0/2.4)` UB on black pixels (zero numerical delta for `x > 0.0031308`).
   - Guards midtone gamma `pow()` in `fsTonemap()` with `select(vec3<f32>(0.0), pow(max(c, vec3<f32>(1e-7)), in.invGammaFlags.xyz), c > vec3<f32>(0.0))`.
   - Clamps 1:1 `textureLoad(sceneTex, ...)` coordinates to `[0, max(textureDimensions(sceneTex, 0) - 1, 0)]`.
2. **`packages/render/src/post/tonemap.ts`:**
   - Moves `this.#attachment.view = opts.outputView` and `encoder.beginRenderPass(this.#passDesc)` inside `try/finally` (`pass?.end()` + unconditional `this.#attachment.view = undefined`) so a `beginRenderPass` throw never retains a destroyed swapchain view.
3. **`packages/render/src/post/tonemap.test.ts`:**
   - Adds regression assertions for both `pow(max(...))` guards, `textureDimensions(sceneTex, 0)` clamping, and `#attachment.view` release on `beginRenderPass` throw.

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `@arcward/render` `tsc --noEmit` & `biome check .` (`428` files, `0` issues): PASS
- `@arcward/render` Node Vitest `src/post/`: **4/4 files, 38/38 tests PASS** (`209 ms`)
- `@arcward/render` Chromium WebGPU `src/post/pass.browser.test.ts` (Apple Metal 3): **1/1 file, 5/5 tests PASS** (`215 ms`)
