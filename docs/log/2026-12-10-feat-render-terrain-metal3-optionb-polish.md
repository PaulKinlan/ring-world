# 2026-12-10 — Terrain Render Pipeline Polish (`packages/render/src/terrain/**`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-terrain-polish`
- **Scope:** Strictly `packages/render/src/terrain/**` + this session log. Zero edits to `packages/core`, `packages/render/src/index.ts`, other render passes, prior logs, or `pnpm-lock.yaml`.

## What changed

1. **Per-channel Metal-3-fast-math-safe `NaN` / `+Inf` output sanitization (`terrain.wgsl`):**
   - Replaced scalar `outPeak` finite check with per-channel ordered comparison `(rawRgb >= vec3<f32>(0.0)) & (rawRgb <= vec3<f32>(1e20))` mapping `NaN`/negative channels to `0.0` and `> 1e20`/`+Inf` channels to `TERRAIN_HDR_CAP` before hue-preserving `min(outPeak, TERRAIN_HDR_CAP) / max(outPeak, 1e-6)` scaling.
2. **Defaulted O'Neill Option B `oneill-banded-v1` band normalization (`pass.ts`):**
   - Exported `terrainBandPairCount(ring)` normalizing omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `'oneill-banded-v1'` to `3` pairs (`3L+3W`), while keeping explicit Option A (`bands < 2 -> 0`), non-banded capped rings (`0`), and open rings (`0`). Wired into both `#uploadParams` and per-frame camera-relative uniform updates.
3. **Zero bare WebGPU enum globals across all 4 runtime modules (`pass.ts`, `cache.ts`, `depth-probe.ts`, `materials/library.ts`):**
   - Guarded all 30+ `GPUBufferUsage.*`, `GPUTextureUsage.*`, and `GPUShaderStage.*` references with `typeof GPU... !== 'undefined'` spec bitflag fallbacks (verified in Node with all three globals deleted).
4. **`shader-f16 -> f32` render pipeline compile fallback & `lastUsedF16` mirror (`pass.ts`):**
   - Wrapped the 8 initial `shader-f16` render pipeline compilations in `try / catch`, falling back cleanly to `TERRAIN_SHADER_WGSL` (`usingF16 = false`) if a driver rejects `shader-f16`. Exposed `lastUsedF16` (reset on `destroy()`).
5. **Bit-exact `#paramsBuffer` upload deduplication (`pass.ts`):**
   - Added zero-allocation `Uint32Array` `#lastUploadedParamsU32` comparison via `#flushParams(device)` so repeated stationary frames upload `0` bytes (`lastParamsUploadedBytes === 0`, reset in `init()` and `destroy()`).
6. **Tests (`pass-lifecycle.test.ts`, `oneill-native.browser.test.ts`):**
   - Added Node unit tests pinning per-channel `NaN`/`+Inf` guards, `terrainBandPairCount`, zero-stub execution, `f16 -> f32` compile fallback, and `0`-byte `#paramsBuffer` deduplication.
   - Extended real Apple Metal 3 WebGPU test (`oneill-native.browser.test.ts`) verifying defaulted Option B `oneill-banded-v1` (`bands: undefined`) discards window strips (`0` lit pixels), `lastUsedF16 === usingF16`, and `lastParamsUploadedBytes === 0` on repeated stationary frames.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/terrain/`: **49 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/render --project node src/terrain/ src/frame/passes.test.ts`: **14/14 files, 106/106 PASS (`1.16 s`; WASM select `0.1983 ms`, synthetic `0.366 ms`, coastal tile bake `0.123 ms`)**
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/terrain/oneill-native.browser.test.ts src/terrain/surfaces-wiring.browser.test.ts src/terrain/water-glint.browser.test.ts src/terrain/ocean-seam.browser.test.ts`: **4/4 files, 11/11 PASS on `apple metal-3` (`6.27 s`, `0` GPU validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,175` modules, `1.12 s`)**
