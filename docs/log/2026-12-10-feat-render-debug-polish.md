# 2026-12-10 — Core `debug/` Headless Bitflags, Uniform Dedup, `f32` Clamping & Metal-3 WGSL Hardening

- **Agent / tool:** Antigravity (`bank-lip`, previous model)
- **Branch:** `antigravity/feat-render-debug-polish`
- **Scope:** `packages/render/src/debug/{pass.ts,pass.test.ts}`

## What changed

1. **Headless WebGPU bitflag fallbacks (`packages/render/src/debug/pass.ts`):**
   - Replaced bare `GPUShaderStage.FRAGMENT` and `GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST` references with call-time spec numeric bitflag fallbacks (`0x2` and `0x40 | 0x08`) so `DebugGridPass.init()` works cleanly in headless Node runtimes without browser WebGPU globals.
2. **Zero-alloc steady-state uniform upload deduplication & `f32` overflow clamping (`packages/render/src/debug/pass.ts`):**
   - Added bit-exact `Uint32Array` deduplication over `#params` (`#dataU32` / `#uploadedU32`) and exposed `lastUploadedBytes` (`16` on dirty upload, `0` on steady-state skip, reset in `init()`, `destroy()`, and skipped `encode()` calls).
   - Clamped `toZero`, `u`, and `h` to `[-1e20, 1e20]` with `-0 -> 0` normalization (`clampGridF32`) before writing to `Float32Array` so extreme finite `float64` coordinates (e.g. `C = 1e308, absS = 1e40`) never overflow to `±Infinity` in the GPU uniform buffer.
   - Added defensive null/undefined guards for `ctx.encoder`, `ctx.frameUniforms`, `ctx.colorView`, and `ctx.depthView`.
3. **Metal-3 fast-math-safe ordered WGSL guards (`packages/render/src/debug/pass.ts`):**
   - Replaced `let miss = dir.z >= -1e-4 || camH <= 0.0;` (which fails open on `NaN`) with ordered range `let hit = (dir.z < -1e-4) && (camH > 0.0) && (camH <= 1e12); let miss = !hit;`.
   - Added ordered finite range guards for `o.color` (`(c >= vec3<f32>(0.0)) & (c <= vec3<f32>(16.0))`) and `o.depth` (`(rawDepth >= -1e20) && (rawDepth <= 1e20)`), with zero self-equality NaN checks.
4. **Regression tests (`packages/render/src/debug/pass.test.ts`):**
   - Added unit coverage for headless init with `GPUShaderStage`/`GPUBufferUsage` `undefined`, steady-state `lastUploadedBytes` (`16 -> 0 -> 16 -> 0` including `-0`), extreme `f64 -> f32` finiteness, missing attachments, and Metal-3 ordered WGSL guards.

## Verification

- `./node_modules/.bin/biome check packages/render/src/debug/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/debug/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 6/6 PASS (`1.16 s`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/debug/pass.browser.test.ts`): **1/1 file, 1/1 PASS (`115 ms`, `1.73 s` total, `0` GPU validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,180` modules, `1.27 s`)**
