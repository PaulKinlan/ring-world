# Session log: fix weather-terminator TAA dynres unprojection, solar-opposition NaN, async init, and pass cleanup (#1278)

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** #1278 (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-1278-weather-terminator`
- **Scope:** `packages/render/src/weather-terminator/{weather-terminator.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` and this log file.

## Fixes

1. **TAA dynamic-resolution unprojection (`weather-terminator.wgsl`):**
   - Computed `let safeDims = max(dims, vec2<i32>(1)); let invInternal = 1.0 / vec2<f32>(safeDims);` from `textureDimensions(depthTex)` and replaced `frame.viewport.zw` in `pixelToNdc(fragPos.xy, invInternal)` so dawn mist height slabs and dew glints stay locked to geometry under M1.5 TAA dynamic resolution scaling.
2. **Zero-vector normalization NaN guards (`weather-terminator.wgsl`):**
   - Guarded both `sunDir` (`sLen2 > 1e-8`) and `halfVec = viewDir + sunDir` (`hLen2 > 1e-8`) with `inverseSqrt(max(len2, 1e-8))` + unit-Z fallbacks so exact solar opposition (`viewDir == -sunDir`) can never emit `NaN` into `rgba16float` scene color, TAA history, or HDR bloom.
3. **Async pipeline compilation + `#initToken` cancellation (`pass.ts`):**
   - Uses `createRenderPipelineAsync` (falling back to `createRenderPipeline` on minimal mocks) before allocating `paramsBuffer`, checking `#initToken` before/after buffer creation and destroying `paramsBuffer` on stale abort or OOM catch.
4. **Coalesced viewport sizing + `try/finally` pass cleanup (`pass.ts`):**
   - Resolves coalesced `sharedColorPass` viewport/scissor from `targets.internalWidth`/`internalHeight` (falling back to `ctx.width`/`ctx.height`) with `typeof ... === 'function'` guards.
   - Wraps standalone `beginRenderPass` in `try/finally` so `rp.end()` always runs and `#colorAttachment.view` is unconditionally cleared.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/render` `tsc --noEmit`: PASS
- `@arcward/render` `biome check .`: PASS (`0` issues)
- `@arcward/render` Node (`src/weather-terminator/`): **2/2 files, 4/4 tests PASS**
- `@arcward/render` Chromium WebGPU (`src/weather-terminator/pass.browser.test.ts`): **1/1 file, 4/4 tests PASS** (verifies 2x TAA dynres matches 1x native within `< 1e-3`, exact solar opposition emits `0` non-finite pixels, `0` WebGPU validation errors).
