# 2026-12-10 — Core Temporal Resolve (TAA) Pipeline Polish (`packages/render/src/resolve/**`)

**Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`  
**Branch:** `antigravity/feat-render-resolve-polish`

## What I Did

1. **Metal 3 `-ffast-math`-safe ordered `NaN` / `+Inf` sanitization (`packages/render/src/resolve/resolve.wgsl`):**
   - Upgraded `sane(c)` from `min(select(0, c, c >= 0), MAX_RADIANCE)` to strict ordered range comparison `select(select(0.0, MAX_RADIANCE, c > MAX_RADIANCE), c, (c >= 0.0) & (c <= MAX_RADIANCE))` so `NaN` and negative texels map to `0.0` and `+Inf` maps to `MAX_RADIANCE` without `min()` under Metal 3 `-ffast-math`.
2. **`shader-f16 -> f32` pipeline compile fallback, `lastUsedF16` & `lastUploadedBytes` (`packages/render/src/resolve/pass.ts`):**
   - Extracted render (`fsResolve`, `fsUpscale`) and compute (`csResolve`, `csUpscale`) pipeline compilation into `compilePipelines(useF16)` inside `init()` with `#initGen`-guarded `f16 -> f32` compile fallback.
   - Exposed `lastUsedF16` mirror alongside `usingF16` and `lastUploadedBytes` diagnostic getter (`48` when dirty, `0` on steady-state dedup, reset in `init()` and `destroy()`).
3. **Headless WebGPU bitflags & `PassTimer` fault isolation (`packages/render/src/resolve/workbench.ts`, `packages/render/src/resolve/harness.ts`):**
   - Guarded every bare `GPUBufferUsage.*`, `GPUTextureUsage.*`, `GPUShaderStage.*`, and `GPUMapMode.*` reference in `workbench.ts` and `harness.ts` with call-time spec-exact numeric fallbacks (`0x0001..0x0200`, `0x01..0x10`, `0x2`, `0x0001`).
   - Wrapped `rb.buffer.mapAsync(...)` and `this.onSample(...)` in `workbench.ts` `PassTimer.afterSubmit()` with `try / catch` so synchronous errors reset `rb.busy = false` cleanly and callback throws never escape the `mapAsync` microtask chain.
4. **Tests (`packages/render/src/resolve/pass.test.ts`):**
   - Verified ordered Metal-3-safe `sane(c)` and zero self-equality checks in `RESOLVE_WGSL`.
   - Added unit test verifying `ResolvePass` `shader-f16 -> f32` compile fallback, `lastUsedF16`, and `lastUploadedBytes` (`48 -> 48 -> 0 -> 0` on `destroy()`).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/resolve/`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/resolve/ src/frame/passes.test.ts`): **5/5 files, 56/56 PASS (`2.14 s`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/resolve/{pass,rebase}.browser.test.ts`): **2/2 files, 16/16 PASS (`3.27 s`, `0` GPU validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,180` modules, `1.11 s`)**
