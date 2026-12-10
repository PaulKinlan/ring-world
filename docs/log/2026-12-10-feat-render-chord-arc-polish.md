# 2026-12-10 — Chord Arc Render Pass Polish (`?flags=chord-arc`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-chord-arc-polish`
**Scope:** `packages/render/src/chord-arc/{arc.ts,chord-arc.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`

## What Changed

1. **`reducedMotion` timestamp freeze, wrapped live phase, `0`-alloc `resultOut` & safe `deltaPosS` (`arc.ts`):**
   - Froze `uniforms[1] = reducedMotion ? 0 : floorMod(safeTime, 3_600)` so steady-state `reducedMotion` frames produce byte-identical uniforms (`0`-byte upload skip) and live animation phase stays sharp in `f32`.
   - Exported `CHORD_ARC_MAX_HDR = 1.65`, added `MutableChordArcPackResult` + optional `resultOut` parameter on `packChordArcInto` for true 0-alloc per-frame packing in `pass.ts`, and wrapped `deltaPosS` in `safeDeltaPosS` so non-quantised circumferences never throw inside `encode()`.

2. **Metal 3 `shader-f16` support, `exp2` clamps & hue-preserving HDR cap (`chord-arc.wgsl`):**
   - Added `ca_f`/`ca_vec3` aliases (`shader-f16` + `f32`) with all `exp2` exponents clamped in `f32` (`min(..., 40.0)`) before `ca_f` casts.
   - Added Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampChordArcHdr(rgb, CA_MAX_HDR)` replacing unclamped `col * energy` output (eliminating additive HDR blowouts & `NaN` propagation).

3. **Independent uniform + storage deduplication (`0`-byte steady-state), coalescing without standalone encoder & `f16 -> f32` fallback (`pass.ts`):**
   - Exported `buildChordArcShaderWgsl(useF16)` and `CHORD_ARC_SHADER_F16_WGSL`, added `usingF16` / `lastUsedF16` / `lastUploadedBytes` telemetry (all reset cleanly in `destroy()`), and added automatic `shader-f16 -> f32` compile fallback in `init()` with error teardown and post-allocation token guard.
   - Checked `#layout` up front and resolved `sharedColorPass` & `sharedPipe` BEFORE requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass`.
   - Added zero-allocation `#lastUploadedUniforms` AND `#lastUploadedStorage` deduplication so steady-state `reducedMotion` frames upload `0` bytes and static trajectories only re-upload uniforms when animation advances.

4. **Regression tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added Node unit tests covering `f16`/`f32` WGSL invariants (`clampChordArcHdr`, `40.0`), `reducedMotion` `u[1] === 0` freeze, wrapped `timeS`, zero-alloc `resultOut`, coalescing without standalone encoder/colorView, `0`-byte uniform+storage upload deduplication, and `f16 -> f32` compile fallback.
   - Added real Apple Metal 3 Chromium WebGPU assertions verifying `lastUploadedBytes === 0` on steady-state `reducedMotion` and `lastUsedF16 === usingF16`.

## Verification

- `./node_modules/.bin/biome check packages/render/src/chord-arc/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/chord-arc/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 10/10 PASS (`1.11 s`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/chord-arc/pass.browser.test.ts`): **1/1 file, 1/1 PASS (`164 ms`, `0` GPU validation errors; `lastUploadedBytes === 0` on steady-state `reducedMotion`; `lastUsedF16 === usingF16`)**
