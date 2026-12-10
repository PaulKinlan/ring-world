# Log: Meadow Butterflies Pass Polish (`?flags=meadow-butterflies`, order `383`)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-meadow-butterflies-polish`
- **Scope:** `packages/render/src/meadow-butterflies/{meadow-butterflies.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`

## What Changed

1. **`meadow-butterflies.wgsl`:**
   - Replaced both Early-Z-breaking `discard` statements (`distFade <= 0.005` and `alpha <= 0.015`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false` (`one / one-minus-src-alpha`), and added a vertex-stage `distFade <= 0.005 || wingspan <= 0.0` degenerate-quad cull with zero-initialized varyings.
   - Replaced bare `normalize(cross(toCam, camRight))` with length-guarded `rawUp / max(1e-4, length(rawUp))`.
   - Replaced channel-clipping `min(rawRgb, vec3<f32>(hdrCap))` with Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampMeadowButterfliesHdr(rawRgb, hdrCap)` (`MB_HDR_CAP = 0.55`), clamped `params.starRgb.xyz` to `[0, 64]`, and clamped `f16` varyings (`wingOpen`, `species`, `distFade`, `sunCatch`, `flapRaw`).
2. **`placement.ts`:**
   - Exported `MEADOW_BUTTERFLIES_HDR_CAP = 0.55`, `meadowButterfliesOneillBandPairCount(ring)` (explicit even/odd `bands >= 2`, defaulted/non-finite capped `oneill-banded-v1` -> `3`, Option A `bands <= 1` / open `'rim'` -> `0`), and multi-tile-safe zero-alloc `isMeadowButterfliesPosInOneillWindow(ring, pos)`.
   - Evaluated O'Neill Option B glass window strip phase directly against `meadowButterfliesOneillBandPairCount` so defaulted `oneill-banded-v1` excludes glass strips with `0` draws, normalized `ring.generator` (trimmed lowercase), expanded cell & ground cache keys to use `meadowButterfliesOneillBandPairCount(ring)` + normalized `generator`, guarded non-finite camera/atmosphere/luminosity/width scalars, and added `lastUsedF16` & `lastUploadedBytes` stats.
3. **`pass.ts`:**
   - Added pre-`writeBuffer` guards for missing `ctx.view`, `ctx.frameUniforms`, and render targets, and enabled coalescing into both `sharedColorPass.hasDepth` and `sharedColorPass.hasReadOnlyDepth` even when standalone views/encoder are absent.
   - Froze `lightAtInto` to `MEADOW_BUTTERFLIES_FROZEN_TIME_S` under `reducedMotion`, wrapped live `simTimeS` with `floorMod(safeTimeS, 8192)`, added zero-alloc `#uploadedParams` + `#uploadedInstances` deduplication (`lastUploadedBytes === 0` steady state), exported prebuilt `MEADOW_BUTTERFLIES_SHADER_F16_WGSL`, `deviceHasShaderF16`, `MEADOW_BUTTERFLIES_PASS_ORDER`, `MEADOW_BUTTERFLIES_HDR_CAP`, `MeadowButterfliesPassOptions`, and options-capable `createMeadowButterfliesPass(opts?)`, and hardened `init()` (`.catch` sync + `f16 -> f32` fallback, dual async token guards, safe cleanup) & `destroy()`.
4. **`pass.test.ts` & `pass.browser.test.ts`:**
   - Added regression coverage for Early-Z-safe WGSL (no `discard`, no bare `normalize(cross(...))`), `clampMeadowButterfliesHdr`, defaulted `oneill-banded-v1` Option B exclusion, `hasReadOnlyDepth` coalescing, missing-target `0`-`writeBuffer` skip, `f16 -> f32` fallback, and `0`-byte steady-state upload dedup on both Node and real Apple Metal 3 WebGPU.

## Verification

- `./node_modules/.bin/biome check packages/render/src/meadow-butterflies/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/meadow-butterflies/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 9/9 PASS (`cpu.meadow-butterflies warm pack: 0.0459 ms/frame` vs `< 0.15 ms` budget)**
- Real Apple Metal 3 Chromium WebGPU (`src/meadow-butterflies/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`155 ms`, `gpu.meadow-butterflies 1080p high (f16=true, sw=false, drawn=144, calls=1): p50=0.1041 ms p95=0.1055 ms (n=16)`, `0` GPU validation errors)**
