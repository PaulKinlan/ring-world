# 2026-12-10 — Core Overview Horizon Skirt Render Pipeline Polish (`packages/render/src/horizon-skirt/**`)

**Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`  
**Branch:** `antigravity/feat-render-horizon-skirt-polish`

## What I Did

1. **Replaced 7 broken Metal 3 `-ffast-math` self-equality `NaN` checks (`packages/render/src/horizon-skirt/skirt.wgsl`):**
   - Replaced `rgb.{r,g,b} == rgb.{r,g,b}` in `skirtClampHdr` and `frame.sunDir.w == frame.sunDir.w` / `rawSun.{r,g,b} == rawSun.{r,g,b}` in `fs` with Metal-3-safe ordered comparisons (`(rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20))`, `rawSunVis >= 0.0 && rawSunVis <= 1.0`, `(rawSun >= vec3<f32>(0.0)) & (rawSun <= vec3<f32>(1e12))`), plus guarded `skirt.tint.xyz` `[0.0, 16.0]` before casting to `skvec3` (`vec3<f16>`).
2. **Overflow-safe Option B window wrap & defaulted `oneill-banded-v1` normalization (`packages/render/src/horizon-skirt/geometry.ts`):**
   - Normalized omitted, nullish, or non-finite `bands` with trimmed lowercase `'oneill-banded-v1'` on `ends === 'caps'` to `3` pairs (`3L+3W`), keeping Option A (`bands < 2`) and open rings at `0`.
   - Replaced overflow-prone `pos.ts0 * TILE_BASE_M + pos.s` in `isHorizonSkirtPosInOneillWindow` with `ringFraction(pos.ts0, pos.s, C)` (verified at `ts0 = 5 * 2^1018` where `ts0 * 64 === Infinity`).
3. **`shader-f16 -> f32` pipeline compile fallback, `lastUsedF16` & bit-exact `#uniformBuffer` upload dedup (`packages/render/src/horizon-skirt/pass.ts`):**
   - Extracted the 3 base pipelines (`pipeline`, `pipelineEqual`, `prepassPipeline`) into `buildBasePipelines(useF16)` in `init()` with `try / catch` fallback retrying `f32` shaders if `shader-f16` compilation throws.
   - Exposed `lastUsedF16` mirror alongside `usingF16` and `lastUploadedBytes` diagnostic getter.
   - Added zero-alloc `Uint32Array` bit-exact comparison in `#flushUniforms()` skipping redundant 96-byte `device.queue.writeBuffer` uploads on unchanged frames (reset in `init()` and `destroy()`).
4. **Tests (`geometry.test.ts`, `pass.test.ts`):**
   - Verified zero self-equality `NaN` checks in `skirt.wgsl`, non-finite `bands` + whitespace/case `oneill-banded-v1` normalization, overflow-safe `ts0 = 5 * 2^1018` Option B window classification, steady-state `0`-byte `#uniformBuffer` dedup, and `shader-f16 -> f32` compile fallback.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/horizon-skirt/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/horizon-skirt/ src/frame/passes.test.ts`): **3/3 files, 21/21 PASS (`955 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/horizon-skirt/pass.browser.test.ts`): **1/1 file, 4/4 PASS (`1.71 s`, `encodeMs = 0.004 ms`, `0` GPU validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,179` modules, `1.19 s`)**
