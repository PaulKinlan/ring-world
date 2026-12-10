# 2026-12-10 — Core GroundCover Render Pipeline Polish (`packages/render/src/groundcover/**`)

**Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`  
**Branch:** `antigravity/feat-render-groundcover-polish`

## What I Did

1. **Replaced 14 broken Metal 3 `-ffast-math` self-equality `NaN` checks (`groundcover.wgsl`, `rock.wgsl`, `scatter.wgsl`):**
   - Replaced all 7 `x == x` `NaN` guards in `groundcover.wgsl` (`gcHdrClamp` & `fs` `sunVis`/`sunCol`) and all 7 `x == x` `NaN` guards in `rock.wgsl` (`rockHdrClamp` & `fsRock` `sunVis`/`sunCol`) with Metal-3-safe ordered comparisons (`(rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20))`, `rawSunVis >= 0.0 && rawSunVis <= 1.0`, `(rawSun >= vec3<f32>(0.0)) & (rawSun <= vec3<f32>(1e12))`).
   - Guarded `alb` and `in.col` with ordered `[0.0, 4.0]` comparisons before casting to `gcvec3` (`vec3<f16>`) in `groundcover.wgsl`, and guarded `frame.sunDir.w` with an ordered `[0.0, 1.0]` check in `scatter.wgsl`.
2. **Overflow-safe Option B window wrap & defaulted `oneill-banded-v1` normalization (`cell.ts`):**
   - Updated `groundCoverOneillBandPairCount` to treat omitted, nullish, or non-finite `bands` on `ends === 'caps'` with trimmed lowercase `generator === 'oneill-banded-v1'` as `3` pairs (`3L+3W`), while keeping Option A (`bands < 2`) and open rings at `0`.
   - Replaced overflow-prone `pos.ts0 * TILE_BASE_M + pos.s` in `isGroundCoverPosInOneillWindow` with overflow-safe `ringFraction(pos.ts0, pos.s, C)` (verified with exact float64 `ts0 = 5 * 2^1018` where `ts0 * TILE_BASE_M === Infinity`).
3. **`shader-f16 -> f32` pipeline compile fallback, `lastUsedF16`, and bit-exact `#paramsBuffer` dedup (`pass.ts`):**
   - Extracted the 4 lit render pipelines (`render`, `equal`, `rock render`, `rock.equal`) into `buildLitPipelines(useF16)` inside `#initInternal()` with `#initGen`-guarded `f16 -> f32` fallback (leaving `f32` compute and prepass pipelines compiling once).
   - Added `lastUsedF16` mirror alongside `usingF16` and `lastParamsUploadedBytes` diagnostic getter.
   - Added zero-alloc `Uint32Array` bit-exact comparison before `device.queue.writeBuffer(paramsBuffer, ...)` skipping redundant uploads on unchanged frames (reset in `#initInternal()` and `#destroyGpuResources()`).
4. **Tests (`cell.test.ts`, `pass.test.ts`, `pass.browser.test.ts`):**
   - Added unit tests for non-finite `bands` + whitespace/case `oneill-banded-v1` normalization, overflow-safe `ts0 = 5 * 2^1018` Option B window classification, zero self-equality `NaN` checks in `groundcover.wgsl` & `rock.wgsl`, `shader-f16 -> f32` compile fallback, and bit-exact `#paramsBuffer` upload deduplication.
   - Added real Apple Metal 3 WebGPU assertions in `pass.browser.test.ts` verifying `lastUsedF16` and finite rendering under `NaN` / `+Inf` `sunColor` inputs.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/groundcover/`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/groundcover/ src/frame/passes.test.ts`): **5/5 files, 32/32 PASS (`782 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/groundcover/pass.browser.test.ts`): **1/1 file, 11/11 PASS (`7.85 s`, `Metal 3 1080p high gpu.groundcover (n=4): p50=1.4664 ms p95=1.8687 ms`, `0` GPU validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,177` modules, `1.16 s`)**
