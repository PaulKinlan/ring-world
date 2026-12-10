# 2026-12-10 — River Dragonflies Pass Polish (`packages/render/src/river-dragonflies/**`)

- **Agent:** `antigravity gemini-4-neon` (`waterfalls`)
- **Branch:** `antigravity/feat-render-river-dragonflies-polish`
- **Scope (`6` files):**
  - `packages/render/src/river-dragonflies/river-dragonflies.wgsl`
  - `packages/render/src/river-dragonflies/placement.ts`
  - `packages/render/src/river-dragonflies/pass.ts`
  - `packages/render/src/river-dragonflies/pass.test.ts`
  - `packages/render/src/river-dragonflies/pass.browser.test.ts`
  - `docs/log/2026-12-10-feat-render-river-dragonflies-polish.md`

## Changes
1. **`river-dragonflies.wgsl`:**
   - Replaced both Early-Z-breaking `discard;` statements (`distFade <= 0.005` and `alpha <= 0.015`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false` (`one / one-minus-src-alpha`), and added early vertex culling (`clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0)`) with zero-initialized varyings when `distFade <= 0.005`.
   - Guarded `camUp` normalization (`rawUp / max(1e-4, length(rawUp))`) instead of bare `normalize(cross(...))`, clamped packed `f16` varyings to `[0, 1]`, pre-clamped `params.starRgb.xyz` to `[0, 64]`, and replaced channel-clipping `min(rawRgb, hdrCap)` with Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampRiverDragonfliesHdr(rgbIn, capIn)` (`RD_HDR_CAP = 0.55`).
2. **`placement.ts`:**
   - Exported `RIVER_DRAGONFLIES_HDR_CAP = 0.55`, `riverDragonfliesOneillBandPairCount(ring)` (handling explicit even/odd `bands >= 2`, defaulted capped `oneill-banded-v1` with omitted/non-finite `bands` -> `3`, Option A `bands <= 1` and open `'rim'` rings -> `0`), and zero-alloc multi-tile `isRiverDragonfliesPosInOneillWindow(ring, pos)`.
   - Updated `isRiverDragonfliesInOneillWindow` to evaluate strip phase directly against `riverDragonfliesOneillBandPairCount(ring)` so defaulted `oneill-banded-v1` cylinders strictly exclude transparent glass window strips with `0` draws.
   - Keyed both cell and ground caches on `riverDragonfliesOneillBandPairCount(ring)` and trimmed lowercase `ring.generator`; normalized `BARREN_BIOME_GENERATORS` / `WETLAND_RICH_GENERATORS` lookups; guarded non-finite `airDensity`, `luminositySun`, `camAbsS`, `camU`, `camHM`, and `ring.widthM`; added `lastUsedF16` and `lastUploadedBytes` to `RiverDragonfliesPassStats`.
3. **`pass.ts`:**
   - Exported prebuilt `RIVER_DRAGONFLIES_SHADER_F16_WGSL`, `deviceHasShaderF16`, `RIVER_DRAGONFLIES_PASS_ORDER`, `RIVER_DRAGONFLIES_HDR_CAP`, `RiverDragonfliesPassOptions`, and options-capable `createRiverDragonfliesPass(opts?)` (preserving `default === createRiverDragonfliesPass`).
   - Hardened `init()` with cleanup-first `destroy()`, `.catch` sync `createRenderPipeline` fallback, `f16 -> f32` fallback, dual async token cancellation guards, and `try/catch` buffer teardown.
   - Guarded `ctx?.view`, `ctx.frameUniforms`, `canCoalesce` (`shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth)`), and standalone targets (`colorView`, `depthView`, `encoder.beginRenderPass`) at the top of `encode()` before terrain probing or `writeBuffer`.
   - Froze `lightAtInto` timestamp to `RIVER_DRAGONFLIES_FROZEN_TIME_S` under `reducedMotion`, wrapped live `simTimeS` via `floorMod(safeTimeS, 8192)`, and added zero-alloc `#uploadedParams`/`#uploadedInstances` deduplication (`lastUploadedBytes === 0` on unchanged steady-state frames, reset cleanly in `init()`/`destroy()`).

## Measurements & Verification
- `./node_modules/.bin/biome check packages/render/src/river-dragonflies/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/render --project node src/river-dragonflies/pass.test.ts src/frame/passes.test.ts`: **2/2 files, 8/8 PASS** (`cpu.river-dragonflies warm pack: 0.0611 ms raw (0.0611 ms norm, factor=1.00)` vs `< 0.15 ms` budget)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/river-dragonflies/pass.browser.test.ts`: **1/1 file, 3/3 PASS (`169 ms`)** on real Apple Metal 3 Chromium WebGPU (`f16=true, sw=false, drawn=144, calls=1: p50=0.1052 ms p95=0.1071 ms (n=16)`, `0` GPU validation errors, `lastUploadedBytes === 0` steady-state, defaulted Option B `0`-draw exclusion)
