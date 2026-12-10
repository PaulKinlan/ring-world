# Session Log — M4 Physical Artifacts Render Pass Polish (`?flags=physical-artifacts`)

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-artifacts-polish`
- **Scope:** `packages/render/src/artifacts/{types.ts,artifacts.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (`6` files total; zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`).

## What Changed

1. **Defaulted O'Neill Option B `oneill-banded-v1` Exclusion Fix (`types.ts`):**
   - Exported `artifactsOneillBandPairCount(ring)` (normalizing explicit `bands >= 2` and omitted/non-finite `bands` on `ends === 'caps' && generator === 'oneill-banded-v1'` to `3` pairs; `0` on Option A `bands <= 1` or open rings).
   - Updated `isArtifactInOneillWindow` and `packVisibleArtifactsInto` to use `artifactsOneillBandPairCount(ring)` directly so bottles, wind chimes, and Builders' relics never float over glass skylight bays on defaulted Option B cylinders.

2. **Apple Metal 3 `shader-f16` `NaN`/`+Inf` HDR Overflow Fix (`artifacts.wgsl`):**
   - Promoted `const ARTIFACT_HDR_CAP: f32 = 2.4;` and `clampArtifactHdr(rgb: vec3<f32>) -> vec3<f32>` to `f32` with explicit `NaN` sanitization (`select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0))`), `[0, 1e20]` finite clamping, and hue-preserving peak scaling (eliminating Metal 3 `f16` `+Inf * (2.4 / +Inf) = NaN` black squares).
   - Sanitized `frame.sunDir.w` and `frame.sunColor.rgb` (`[0.25, 64.0]`) and pre-clamped `in.baseRgb` (`[0, 4]`) and `in.glowRgb` (`[0, 64]`) before `af_v3` casts, preserving zero `pow()`, zero derivatives, and strictly ordered `smoothstep(lo < hi)`.

3. **Read-Only Depth Coalescing Guard, True `0`-Byte `reducedMotion` Deduplication & Options Parity (`pass.ts`):**
   - Fixed coalescing guard to check `hifi.sharedColorPass.hasReadOnlyDepth !== true` (preventing WebGPU validation errors from binding a `depthWriteEnabled: true` pipeline to a read-only depth pass) and guarded standalone `ctx.encoder.beginRenderPass` before `writeBuffer`.
   - Froze `paramsData[2]` (`timeS`) to `0` under `reducedMotion === true` and added zero-alloc `#lastUploadedInstances` & `#lastUploadedParams` deduplication (`lastUploadedBytes === 0`, `stats.lastUploadedBytes === 0` on steady-state `reducedMotion` frames).
   - Added `get reducedMotion()`, `lastUsedF16` mirror alongside `usingF16` (reset cleanly in `destroy()`), and options-capable `createArtifactsPass(opts?)`.

4. **Unit & Real Apple Metal 3 WebGPU Regression Coverage (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added Node unit test pinning `f32` `clampArtifactHdr`, `[0, 64]`/`1e20` clamps, `sunDir.w`/`sunColor.rgb` sanitization, defaulted Option B `oneill-banded-v1` (omitted & `NaN` `bands`, Option A, open ring, multi-tile `TILE_BASE_M` wrap), `hasReadOnlyDepth: true` coalescing guard, `createArtifactsPass(opts)`, `usingF16`/`lastUsedF16` reset, and `0`-byte `reducedMotion` upload skip.
   - Extended real Apple Metal 3 WebGPU test with `0` WebGPU validation errors (`pushErrorScope('validation')`), `stats.lastUploadedBytes === 0` under `reducedMotion`, defaulted Option B `oneill-banded-v1` `0`-draw/`0`-RGB exclusion, and `f32`/`shader-f16` `getCompilationInfo()` zero-error checks.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/artifacts/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/artifacts/ src/frame/passes.test.ts`): **2/2 files, 9/9 PASS (`1.49 s`)**
  - `packVisibleArtifactsInto(96 -> 64) normalised = 0.00830 ms/frame` (real target `< 0.05 ms/call`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/artifacts/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`627 ms`, `0` WebGPU validation errors)**
  - `[render-artifacts] f16=true showcaseRgb=324938 frozenDiff=0 optionBFiltered=2 occRgb=0`
  - `[render-artifacts] 64-instance frame best=0.155 ms norm=0.150 ms (factor=1.10 f16=true sw=false cap=3 ms)` (real target `< 0.30 ms`)
