# 2026-12-09 — `fix(render/shader-debug)` (#1625)

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@water-border`)
- **Issue:** #1625
- **Branch:** `antigravity/fix-1625-shader-debug-guards`
- **Owned files:** `packages/render/src/shader-debug/{common.wgsl,shader-debug.wgsl,probe.wgsl,pass.ts,pass.test.ts}`, `docs/log/2026-12-09-fix-1625-shader-debug-guards.md`

## What changed

1. **Singular `unprojectPixel` `u.w` guard (`packages/render/src/shader-debug/common.wgsl`):**
   - Guarded `u.xyz / u.w` via `let validW = abs(u.w) > 1e-12; let safeW = select(1.0, u.w, validW); return select(vec3<f32>(0.0), u.xyz / safeW, validW);` (zero eager div-by-zero across both `shader-debug.wgsl` and `probe.wgsl`).
2. **Zero-sized `depthTex` early return & denormal depth guard (`packages/render/src/shader-debug/{shader-debug.wgsl,probe.wgsl}`):**
   - Replaced `max(vec2<i32>(textureDimensions(depthTex, 0)), vec2<i32>(1, 1))` (which masked `0` up to `1` and still executed `textureLoad(depthTex, (0, 0), 0)`) with explicit `dims.x <= 0 || dims.y <= 0` early returns in both `shader-debug.wgsl` and `probe.wgsl`.
   - Guarded `nearM / max(depth, 1e-30)` in `evalDepthColor()`.
3. **Unconditional view cleanup & sync pipeline fallback (`packages/render/src/shader-debug/pass.ts`):**
   - Moved `this.#color.view = ctx.colorView` and `pass = ctx.encoder.beginRenderPass(this.#passDesc)` inside `try/finally` (`pass?.end()` + unconditional view clearing) so a throw from `beginRenderPass` never leaks the frame `GPUTextureView`.
   - Added synchronous `device.createRenderPipeline(pipelineDesc)` fallback in `init()` when `createRenderPipelineAsync` is absent.
4. **Regression tests (`packages/render/src/shader-debug/pass.test.ts`):**
   - Verified sync `createRenderPipeline` fallback, `#color.view` clearing when `beginRenderPass` throws, and all WGSL guards across both `SHADER_DEBUG_WGSL` and `SHADER_DEBUG_PROBE_WGSL`.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec biome check .`: PASS (`434` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/shader-debug/`: **1/1 file, 10/10 tests PASS** (`205 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shader-debug/pass.browser.test.ts`: **1/1 file, 4/4 tests PASS** (`307 ms`, `0` WebGPU validation errors)
