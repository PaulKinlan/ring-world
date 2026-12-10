# Session log: 2026-12-10 — Core Bare-`/` Post-Processing (Bloom + Exposure + ACES Tone-Map) Polish (`packages/render/src/post/**`)

- **Agent / Model:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)
- **Branch:** `antigravity/feat-render-post-polish`
- **Scope:** Strictly inside `packages/render/src/post/**` (`bloom.wgsl`, `tonemap.wgsl`, `bloom.ts`, `tonemap.ts`, `exposure.ts`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`) + this log file. Zero changes to `packages/core`, `packages/render/src/index.ts`, any other render pass, prior logs, or `pnpm-lock.yaml`.

## What was fixed and polished

1. **Real Apple Metal 3 `NaN` bloom-tile bleed & fast-math uniform-poisoning fix (`bloom.wgsl`, `tonemap.wgsl`):**
   - `bloom.wgsl` previously used bare `min(max(c, 0.0), MAX_FP16)` in `sanitizeHdr` / `csDownFused` and zero sanitization in `csDown` / `csUp`, allowing a single `NaN` HDR scene pixel to propagate across a 64×64 bloom tile. Replaced with IEEE-754 guaranteed `NaN`-stripping `sanitizeHdrF32(c) = min(select(vec3<f32>(0.0), c, c >= vec3<f32>(0.0)), MAX_FP16)` across `csDownFirst`, `csDownFused`, `csDown`, and `csUp`.
   - `tonemap.wgsl` previously clamped `frame.sunDir.w`, `frame.exposure.z`, `params.highlightTintSat.w`, and `params.whiteBalanceVignette.w` without ordered-comparison `NaN` guards; on Apple Metal 3 fast-math, `x == x` folds to `true`, so poisoned `NaN` `frame.sunDir.w` / `frame.exposure.z` blackened all `16,368` pixels of a `128×128` output frame! Replaced with ordered finite range checks (`>= 0.0` / `>= -1e20 && <= 1e20`), proven live on Apple Metal 3 (`blackBleed === 0`, `16,368/16,368` surrounding pixels preserved brightly lit!).
2. **Zero-global-stub WebGPU bitflags across the entire `post/` stack (`bloom.ts`, `tonemap.ts`, `exposure.ts`):**
   - Replaced all 25+ bare `GPUShaderStage.*`, `GPUBufferUsage.*`, and `GPUTextureUsage.*` globals with safe numeric WebGPU bitflag fallbacks so `PostPass`, `BloomPyramid`, `TonemapStage`, and `ExposureMeter` initialize and encode in Node/SSR with zero global WebGPU enum stubs.
3. **Zero-byte steady-state `reducedMotion` tone-map uniform deduplication & `lastUsedF16` (`tonemap.ts`, `pass.ts`):**
   - Added zero-allocation `#lastUploadedParams` deduplication and `get lastUploadedBytes(): number` on `TonemapStage` and `PostPass` so steady-state `reducedMotion` frames (where `grainSeed` is locked to `0`) upload **`0` bytes** (`writeBuffer` skipped).
   - Added `get lastUsedF16(): boolean` mirror on `PostPass` (reset cleanly in `destroy()`).

## Verification & measurements

- **Static checks & linting:**
  - `./node_modules/.bin/biome check packages/render/src/post/`: **10 files, 0 issues**
  - `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
  - `node tools/check/src/cli.ts`: **17/17 PASS**
- **Node unit tests (`vitest --project node src/post/ src/frame/passes.test.ts`):**
  - **5/5 files, 53/53 tests PASS** (`1.06 s`, zero global WebGPU stubs on `PostPass` test, `lastUploadedBytes === 0` on steady-state `reducedMotion`).
- **Real Apple Metal 3 WebGPU browser tests (`vitest --project chromium-isolated src/post/pass.browser.test.ts`):**
  - **1/1 file, 7/7 tests PASS** (`582 ms`, `usingF16 = true`, `lastUsedF16 = true`, `0` GPU validation errors; poisoned `4×4` `NaN`/`+Inf`/`-Inf` HDR cluster + `NaN` `sunDir.w`/`exposure.z` with `bloom: 2.0` -> **`0` black-bleed pixels, `16,368/16,368` healthy pixels preserved**; `lastUploadedBytes === 0` & exact `0`-byte pixel parity on steady-state `reducedMotion`).
