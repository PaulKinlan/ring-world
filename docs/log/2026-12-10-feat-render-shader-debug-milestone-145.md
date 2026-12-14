# 2026-12-10 — Milestone #145: Core `shader-debug/` Metal-3 Ordered Depth/Normal/Probe WGSL Guards, Headless Bitflags & Telemetry

- **Agent / tool:** Antigravity (`bank-lip`, previous model)
- **Branch:** `antigravity/feat-render-shader-debug-polish`
- **Scope:** `packages/render/src/shader-debug/{common.wgsl,shader-debug.wgsl,probe.wgsl,pass.ts,probe.ts,pass.test.ts}`

## What changed

1. **Metal-3 fast-math-safe ordered WGSL guards (`common.wgsl`, `shader-debug.wgsl`, `probe.wgsl`):**
   - `common.wgsl`: upgraded `loadDepthChecked` to filter `NaN`/negative/`> 1` depth values via ordered `(d > 0.0) && (d <= 1.0)`; bounded `unprojectPixel` output to `[-1e12, 1e12]`; upgraded `reconstructSurfaceNormal` to reject `NaN`/`+Inf` depth, tangent squared lengths (`<= 1e30`), cross-product squared length (`[1e-6, 1e30]`), and final normal vector bounds.
   - `shader-debug.wgsl`: switched `evalDepthColor`, `evalNormalColor`, and `evalDistanceContours` depth guards from `<= 0.0` (fails open on `NaN`) to `!(depth > 0.0) || !(depth <= 1.0)`, and added an ordered `[0.0, 4.0]` finite HDR output guard in `fs()`.
   - `probe.wgsl`: guarded `req.uv.{x,y}` with ordered finite bounds `[-1e6, 1e6]` before integer pixel conversion and upgraded `depthC` check to `!(depthC > 0.0) || !(depthC <= 1.0)`.
2. **Headless WebGPU bitflag fallbacks & defensive runtime guards (`pass.ts`, `probe.ts`):**
   - Replaced all bare `GPUShaderStage.{FRAGMENT,COMPUTE}`, `GPUBufferUsage.{UNIFORM,COPY_DST,STORAGE,COPY_SRC,MAP_READ}`, and `GPUMapMode.READ` globals with call-time spec numeric bitflag fallbacks (`0x2`, `0x4`, `0x40`, `0x08`, `0x80`, `0x04`, `0x01`, `0x1`).
   - Added `lastUploadedBytes` telemetry to `ShaderDebugPass` (`16` on dirty uniform upload, `0` on steady-state/skipped/destroyed frames), null/undefined guards for `ctx.{encoder,frameUniforms,colorView,depthView}`, and prototype/array-safe `Object.hasOwn` option parsing in `ShaderDebugPass` constructor.
   - Normalized `-0 -> 0` in `clampProbeCoord` and guarded `ShaderDebugProbeSampler.encode()` against nullish GPU handles (resolving pending probes cleanly to `null`).
3. **Regression tests (`pass.test.ts`):**
   - Added Node unit coverage running both `ShaderDebugPass` and `ShaderDebugProbeSampler` with `GPUShaderStage`, `GPUBufferUsage`, and `GPUMapMode` all `undefined`, asserting exact spec bitflag values, `lastUploadedBytes` (`16 -> 0 -> 16 -> 0`), prototype/array `opts` rejection, nullish `encode()` safety, and Metal-3 ordered WGSL guards with zero self-equality NaN checks.

## Verification

- `./node_modules/.bin/biome check packages/render/src/shader-debug/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/shader-debug/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 13/13 PASS (`2.19 s`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/shader-debug/pass.browser.test.ts`): **1/1 file, 4/4 PASS (`278 ms`, `1.55 s` total, `0` GPU validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,180` modules, `1.14 s`)**
