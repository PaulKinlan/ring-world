# 2026-12-10 — Core Horizon Overview Skirt M2/M3/M6 Polish (`packages/render/src/horizon-skirt/**`)

- **Agent / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-horizon-skirt-polish`
- **Scope:** Strictly `packages/render/src/horizon-skirt/{skirt.wgsl,geometry.ts,pass.ts,geometry.test.ts,pass.test.ts,pass.browser.test.ts}` + this session log (zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`).

## What changed
1. **100% `pow()`-free WGSL, finite hue-preserving HDR cap & hardware `shader-f16` (`skirt.wgsl`, `pass.ts`):**
   - Replaced `pow(max(omr, 1e-6), 2.2)` with `exp2(log2(max(omr, 1e-6)) * 2.2)`.
   - Sanitized `frame.sunDir.w` and `frame.sunColor.rgb` against `NaN`/`< 0`/`+Inf`, added `SKIRT_HDR_CAP = 8.0` and `NaN`-/`+Inf`-safe hue-preserving `skirtClampHdr(rgb)` at the single `fs()` exit.
   - Added prebuilt `OVERVIEW_SKIRT_SHADER_F16_WGSL` + `buildOverviewSkirtShaderWgsl(enableF16)` using `alias skf16 = f16; alias skvec3 = vec3<f16>;` strictly on bounded `[0, 16]` sky/reflection tints (with `sunColH = skvec3(min(sunCol, vec3<f32>(16.0)))` pre-clamp so `f16` never overflows; cylinder/vertex/ray/GGX math stays strictly `f32`).
   - Added race-free `get usingF16(): boolean` (reset to `false` in `destroy()`).
2. **Defaulted O'Neill Option B (`oneill-banded-v1` omitted `bands`) glass-bay exclusion (`geometry.ts`, `pass.ts`):**
   - Exported zero-allocation `horizonSkirtOneillBandPairCount(ring)` (module-level `DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const`, returning `3` pairs `3L+3W` for omitted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'`, `0` on open rings & Option A) and multi-tile wrap-safe `isHorizonSkirtPosInOneillWindow(ring, pos)`, wired into `packSkirtUniforms`.
3. **Safe numeric WebGPU bitflags, `reducedMotion`, & tracked async pipelines (`pass.ts`):**
   - Replaced all bare `GPUShaderStage.*`, `GPUBufferUsage.*`, and `GPUTextureUsage.*` globals in `OverviewSkirtPass` with safe numeric bitflag fallbacks (`GPU_STAGE_*`, `GPU_BUF_*`, `GPU_TEX_*`), enabling Node/SSR tests with zero global WebGPU enum stubs.
   - Added `reducedMotion` option/getter/setter, named `createOverviewSkirtPass(options?)`, and tracked `#specColorPromises` / `#specPrepassPromises` with `pendingSpecializedPipelineCount` + `waitForPendingPipelines()`.

## Verification
- `./node_modules/.bin/biome check packages/render/src/horizon-skirt/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/horizon-skirt/` + `src/frame/passes.test.ts`): **3/3 files, 19/19 PASS (`1.67 s`, Node test runs with ZERO global WebGPU enum stubs)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/horizon-skirt/pass.browser.test.ts`): **1/1 file, 4/4 PASS (`433 ms`, `encodeMs = 0.007 ms`, `0` GPU validation errors, `usingF16 === true`, `waitForPendingPipelines() -> 0`, finite hue-preserved `1e6` HDR horizon `<= 8.05`, valley-occlusion lake-blue preservation intact)**.
