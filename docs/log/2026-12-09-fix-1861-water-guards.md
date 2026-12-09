# 2026-12-09 — Fix #1861: `render/water` WGSL `clamp(low>high)`/smoothstep/`u32`/`depthDims` guards, sync pipeline fallback, and isolated `destroy()`/`end()` cleanup

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-1861-water-guards`
**Issue:** `#1861`

## What changed
- **`packages/render/src/water/water.wgsl`**:
  - Fixed `clamp(low > high)` WGSL UB on `specRough` when `baseRough > 0.24` by introducing `let specLo = min(baseRough, 0.24);` and clamping to `[specLo, 0.24]`.
  - Guarded `smoothstep(farStart, farEnd, ...)` in both `fsPrepass` and `fs` with `farStart = max(water.tuning.x, 0.0)` and `farEnd = max(water.tuning.y, farStart + 1.0)` against `low >= high` WGSL UB on zeroed/degenerate uniforms.
  - Added `if (depthDims.x <= 0 || depthDims.y <= 0) { discard; }` in `fs` before `textureLoad(sceneDepthTex, ...)`.
  - Guarded all 4 `u32(max(round(...), 0.0))` float-to-`u32` casts against negative UB.
- **`packages/render/src/water/pass.ts`**:
  - Added `if (dims.x <= 0 || dims.y <= 0) { return vec4<f32>(0.0); }` in `UNDERWATER_FOG_WGSL`.
  - Added synchronous `device.createRenderPipeline(...)` fallback for all 3 pipelines in `WaterPass.init()` when `createRenderPipelineAsync` is absent.
  - Nested `try { pass?.end(); } finally { clear view }` on both standalone water and underwater render passes so throwing `.end()` calls cannot leave `#colorAttachment.view` or `#uwColorAttachment.view` pinned.
  - Isolated all 11 GPU `.destroy()` calls in `WaterPass.destroy()` through `safeDestroy()` so a lost-device throw never leaks subsequent buffers/textures or leaves handles pinned.
- **`packages/render/src/water/pass.test.ts`**:
  - Added unit regression test covering all WGSL guards, synchronous pipeline fallback, throwing `pass.end()`/`uwPass.end()` view cleanup, and throwing `destroy()` isolation across all buffers/textures.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec biome check .`: PASS (`462` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: PASS (`4/4` files, `26/26` tests, `552 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `450 ms`, `0` WebGPU validation errors)
