# Session Log — M6 Builders' Gate Render Pass Polish (`?flags=builders-gate`)

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-builders-gate-polish`
- **Scope:** `packages/render/src/builders-gate/{model.ts,builders-gate.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (`6` files total; zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`).

## What Changed

1. **Defaulted O'Neill Option B `oneill-banded-v1` Classification Fix & Multi-Tile Helper (`model.ts`):**
   - Exported `buildersGateOneillBandPairCount(ring)` (normalizing explicit `bands >= 2` and omitted/non-finite `bands` on `ends === 'caps' && generator === 'oneill-banded-v1'` to `3` pairs; `0` on Option A `bands <= 1` or open rings) and multi-tile wrap-safe `isBuildersGatePosInOneillWindow(ring, pos)` (`absS(pos)` + `floorMod`, `0.015` seam margin).
   - Wired `buildersGateOneillBandPairCount(ring)` into `resolveBuildersGateHabitatMode(ring)`, fixing the bug where defaulted Option B cylinders (`ends: 'caps', bands: undefined, generator: 'oneill-banded-v1'`) were misclassified as `'oneill-option-a'` (`bandPairs: 0`), disabling the Option B barrel window aperture mask.

2. **NaN-Safe Hue-Preserving HDR Cap & Safe `shader-f16` Pre-Cast Clamps (`builders-gate.wgsl`):**
   - Added `NaN`-safe hue-preserving `clampBuildersGateHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32>` sanitizing negative/`NaN` lanes and clamping `maxHdr` into `[0, 64]` before uniform peak-ratio scaling at the single `fs_main()` exit.
   - Added explicit `[0, 64]` pre-cast clamps before `bg_f` / `bg_vec3` casts (`dstStar`, `alloyShade`, `nodeGlow`, `ribWeight`, `einsteinStrength`, `haloSoft`, `irisGlow`, `arcGlow`), preserving zero `pow()`, zero screen-space derivatives, and strictly ordered numeric `smoothstep(lo < hi)`.

3. **True `0`-Byte `reducedMotion` Uniform Deduplication, Options & `lastUsedF16` Mirror (`pass.ts`):**
   - Re-exported `BUILDERS_GATE_MAX_HDR` and `type BuildersGateOptions`, added `get reducedMotion(): boolean`, `lastUsedF16` mirror alongside `usingF16` (committed after async guards and reset cleanly in `destroy()`), and upgraded `createBuildersGatePass(opts?: BuildersGateOptions)` to forward options while keeping the `RenderPassFactory` default export.
   - Added zero-alloc `#lastUploadedUniforms` deduplication + `lastUploadedBytes` telemetry so steady-state `reducedMotion` frames skip `device.queue.writeBuffer` (`0` bytes uploaded).

4. **Unit & Real Apple Metal 3 WebGPU Regression Coverage (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added Node unit test verifying `BUILDERS_GATE_MAX_HDR`, `clampBuildersGateHdr`, `[0, 64]` clamps, comment-stripped zero `pow()`/derivatives, defaulted Option B `oneill-banded-v1` (omitted & `NaN` `bands`, Option A, open ring, multi-tile `TILE_BASE_M` wrap, seam margin), `createBuildersGatePass(opts)`, `usingF16`/`lastUsedF16` reset, and `0`-byte `reducedMotion` uniform upload deduplication.
   - Extended real Apple Metal 3 WebGPU test with `lastUploadedBytes === 0` under `reducedMotion`, defaulted Option B `oneill-banded-v1` (omitted `bands`) barrel masking, `usingF16 === lastUsedF16`, and `f32`/`shader-f16` `getCompilationInfo()` zero-error checks.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/builders-gate/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/builders-gate/ src/frame/passes.test.ts`): **2/2 files, 11/11 PASS (`1.32 s`)**
  - `packBuildersGateInto normalised = 0.02579 ms/frame` (real budget `< 0.05 ms/call`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/builders-gate/pass.browser.test.ts`): **1/1 file, 1/1 PASS (`424 ms`, `0` WebGPU validation errors)**
  - `gpu.builders-gate.encode normalised = 0.5850 ms/frame (sw=false)`
