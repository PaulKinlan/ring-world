# 2026-12-10 — M2/M3/M6 Core Aerial Perspective Render Pass Polish (`packages/render/src/atmosphere/**`)

- **Agent:** Antigravity (`gemini-4-neon`), `bank-lip`
- **Branch:** `antigravity/feat-render-atmosphere-polish`

## What changed

1. **Prebuilt `ATMOS_SHADER_F16_WGSL`, `ATMOS_HDR_CAP = 32`, race-free `usingF16`, and safe numeric WebGPU bitflags (`packages/render/src/atmosphere/pass.ts`):**
   - Exported `ATMOS_HDR_CAP = 32` and prebuilt `ATMOS_SHADER_F16_WGSL = buildAtmosShaderWgsl(true)` so `init()` uses prebuilt WGSL strings directly without per-init regex replacement.
   - Added standardized `get usingF16(): boolean` assigned strictly after the `this.#initToken !== token` cancellation check and reset cleanly to `false` in `destroy()`.
   - Added safe numeric WebGPU bitflag fallbacks (`GPU_STAGE_VERTEX`, `GPU_STAGE_FRAGMENT`, `GPU_BUF_UNIFORM`, `GPU_BUF_COPY_DST`, `GPU_TEX_RENDER_ATTACHMENT`, `GPU_TEX_BINDING`) so Node lifecycle tests run without requiring global WebGPU enum stubs.
2. **Coalesced `ctx.sharedColorPass` (`hasReadOnlyDepth`) support (`packages/render/src/atmosphere/pass.ts`):**
   - On steady-state frames where neither `#rebuildLutsIfNeeded` nor the twilight scatter-blend sub-pass ran on `ctx.encoder` (so `ColorPassCoalescer` has not flushed an open pass), `AtmospherePass.encode()` appends directly into `ctx.sharedColorPass.encoder` when `hasDepth && hasReadOnlyDepth`, applying 5-arg `applySharedColorViewport(shared.encoder, internalWidth, internalHeight, ctx.width, ctx.height)` without calling `.end()`.
   - On LUT-rebuild, blend-update, depthless, or writable-depth frames, falls back cleanly to its standalone `beginRenderPass(this.#passDesc)` with 5-arg `applySharedColorViewport` inside nested `try / finally` view cleanup.
3. **Hue-preserving finite HDR clamping (`packages/render/src/atmosphere/atmosphere.wgsl`, `packages/render/src/atmosphere/lut.wgsl`):**
   - Added `ATMOS_HDR_CAP = 32.0` and `atmosClampHdr(rawCol)` on both the `ATMOS_SLAB_MODE == 1u` fast path and main return path (plus finite `[0, 1]` transmittance clamp) so `NaN`/`+Inf` fireflies never poison `rgba16float` HDR blending or Bloom while keeping all physical radiance in `[0, 32.0]` bit-identical (`0.00%` golden diff).
   - Guarded `lut.wgsl` `dayScatter` and `warmDelta` outputs inside `[-1024, 1024]` with hue-preserving scaling so extreme star radiance cannot overflow `rgba16float` LUT texels into `Inf`.
4. **Tests (`packages/render/src/atmosphere/pass.test.ts`, `packages/render/src/atmosphere/pass.browser.test.ts`):**
   - Pinned `ATMOS_HDR_CAP`, `ATMOS_SHADER_F16_WGSL`, race-free `usingF16` (f32/f16/cancelled/destroy), zero `pow()` / zero derivatives / zero `meta:` across all 3 composed shaders, and coalesced vs sub-pass-flushed vs incompatible `sharedColorPass` behavior.
   - Added real WebGPU browser test pinning `usingF16 === adapter.features.has('shader-f16')`, `device.pushErrorScope('validation') === null`, and finite hue-preserving rendering under `star.colorRGB = [1e6, 1e5, 1e3]`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/render/src/atmosphere/`: **11 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/atmosphere/` — `lut.test.ts`, `pass.test.ts`, `wasm/lut.test.ts`): **3/3 files, 20/20 PASS**
- `@arcward/render` real Apple Metal 3 WebGPU (`--project chromium-isolated src/atmosphere/pass.browser.test.ts`): **1/1 file, 8/8 PASS (`2.49 s`, `0` GPU validation errors, `golden src/atmosphere/__golden__/atmos-seam-128x72.json: 0.00% pixels differ`, `atmosphere CPU per frame: 0.605 ms`, `usingF16 === true`, finite hue-preserving HDR cap verified)**
