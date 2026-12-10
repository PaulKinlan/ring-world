# 2026-12-10 — Core Frame Orchestrator, ToneMap, Targets & Readback Polish (`packages/render/src/frame/**`)

**Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`  
**Branch:** `antigravity/feat-render-frame-polish`

## What I Did

1. **Metal 3 `-ffast-math`-safe per-channel `NaN` / `+Inf` HDR & exposure sanitization (`packages/render/src/frame/tonemap.ts`):**
   - Replaced bare `min(max(hdr, vec3<f32>(0.0)) * exposure, vec3<f32>(65504.0))` in `TONEMAP_WGSL` (where `NaN` texels in `rgba16float` scene color or `NaN` `frame.time.w` could propagate into ACES and sRGB `pow()` under Metal 3 `-ffast-math`) with ordered range comparisons:
     - `safeHdr = select(select(vec3<f32>(0.0), vec3<f32>(65504.0), hdr > vec3<f32>(65504.0)), hdr, (hdr >= vec3<f32>(0.0)) & (hdr <= vec3<f32>(65504.0)))`
     - `exposure = select(select(1.0, 65504.0, rawExp > 65504.0), rawExp, rawExp > 0.0 && rawExp <= 65504.0)`
   - Nested `try { pass?.end(); } finally { this.#attachment.view = undefined ... }` in `ToneMap.encode` so `#attachment.view` is always cleared even when `pass.end()` throws.
2. **Eliminated all remaining bare WebGPU bitflag globals across `packages/render/src/frame/**` (`tonemap.ts`, `targets.ts`, `output.ts`, `testing.ts`, `renderer.ts`, `hifi-workbench.ts`):**
   - Guarded every `GPUShaderStage.*`, `GPUBufferUsage.*`, `GPUTextureUsage.*`, and `GPUMapMode.*` reference with call-time spec-exact numeric bitflag fallbacks (`0x2`, `0x0001..0x0040`, `0x01..0x10`, `0x0001`) so headless environments never throw `ReferenceError`.
3. **Staging `GPUBuffer` leak guard in `captureFrame()` (`packages/render/src/frame/testing.ts`):**
   - Wrapped `mapAsync` / `getMappedRange` / unpack in `try / finally` so staging buffers are always unmapped (when mapped) and destroyed even if `mapAsync` rejects or readback throws.
4. **Tests (`packages/render/src/frame/tonemap.test.ts`):**
   - Updated `TONEMAP_WGSL` guard assertions to require ordered Metal-3-safe `safeHdr` & `exposure` comparisons and zero self-equality checks.
   - Added unit test verifying `ToneMap`, `SceneTargets`, and `TextureOutput` initialize and run with all WebGPU globals set to `undefined`, and that `ToneMap.encode` clears `#attachment.view` even if `pass.end()` throws.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/frame/`: **33 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/frame/`): **10/10 files, 69/69 PASS (`1.11 s`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/frame/{renderer,capture,coalesce}.browser.test.ts`): **3/3 files, 13/13 PASS (`2.53 s`, `seam vs far: 0 of 9216 pixels differ`, `0` GPU validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,178` modules, `1.22 s`)**
