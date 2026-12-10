# 2026-12-10 — Canyon Swifts Pass Polish (`packages/render/src/canyon-swifts/**`)

- **Agent:** `antigravity gemini-4-neon` (`waterfalls`)
- **Branch:** `antigravity/feat-render-canyon-swifts-polish`
- **Scope (`6` files):**
  - `packages/render/src/canyon-swifts/canyon-swifts.wgsl`
  - `packages/render/src/canyon-swifts/placement.ts`
  - `packages/render/src/canyon-swifts/pass.ts`
  - `packages/render/src/canyon-swifts/pass.test.ts`
  - `packages/render/src/canyon-swifts/pass.browser.test.ts`
  - `docs/log/2026-12-10-feat-render-canyon-swifts-polish.md`

## Changes
1. **`canyon-swifts.wgsl`:**
   - Replaced both Early-Z-breaking `discard;` statements (`distFade <= 0.005` and `alpha <= 0.015`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false` (`one / one-minus-src-alpha`), and added vertex-stage `distFade <= 0.005` cull with zero-initialized varyings.
   - Replaced all three bare `normalize(...)` calls (`quadRight`, `camBillboardUp`, `quadFwd`) with guarded `v / max(1e-4, length(v))`, clamped packed `f16` varyings to finite ranges and `params.starRgb.xyz` to `[0, 64]`, and replaced channel-clipping `min(rawRgb, hdrCap)` with Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampCanyonSwiftsHdr(rgbIn, capIn)` (`SW_HDR_CAP = 0.45`).
2. **`placement.ts`:**
   - Exported `CANYON_SWIFTS_HDR_CAP = 0.45`, `canyonSwiftsOneillBandPairCount(ring)` (handling explicit even/odd `bands >= 2`, defaulted capped `oneill-banded-v1` with omitted/non-finite `bands` -> `3`, Option A `bands <= 1` and open `'rim'` rings -> `0`), and zero-alloc multi-tile `isCanyonSwiftsPosInOneillWindow(ring, pos)`.
   - Evaluated window strip phase directly against `canyonSwiftsOneillBandPairCount(ring)` so defaulted `oneill-banded-v1` cylinders strictly exclude glass window strips with `0` draws.
   - Keyed `syncRingFingerprint` on `canyonSwiftsOneillBandPairCount(ring)` and trimmed lowercase `ring.generator`; normalized `glacial-icecap-v1` / `CLIFF_RICH_GENERATORS` checks; guarded non-finite `airDensity`, `luminositySun`, `camAbsS`, `camU`, `camHM`, and `ring.widthM`; added `lastUsedF16` and `lastUploadedBytes` to `CanyonSwiftsPassStats`.
3. **`pass.ts`:**
   - Exported prebuilt `CANYON_SWIFTS_SHADER_F16_WGSL`, `deviceHasShaderF16`, `CANYON_SWIFTS_PASS_ORDER`, `CANYON_SWIFTS_HDR_CAP`, `CanyonSwiftsPassOptions`, and options-capable `createCanyonSwiftsPass(opts?)` (`default === createCanyonSwiftsPass`).
   - Guarded `ctx?.view`, `ctx.frameUniforms`, `canCoalesce` (`shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth)`), and standalone targets (`colorView`, `depthView`, `encoder.beginRenderPass`) at the top of `encode()` before terrain probing or `writeBuffer`.
   - Hardened `init()` with cleanup-first `destroy()`, `.catch` sync `createRenderPipeline` fallback, `f16 -> f32` fallback, dual async token guards, and `try/catch` buffer teardown; froze `lightAtInto` timestamp to `CANYON_SWIFTS_FROZEN_TIME_S` under `reducedMotion`, normalized sun direction, wrapped live `simTimeS` via `floorMod(safeTimeS, 8192)`, and added zero-alloc `#uploadedParams`/`#uploadedInstances` deduplication (`lastUploadedBytes === 0` steady state, reset cleanly in `init()`/`destroy()`).

## Measurements & Verification
- `./node_modules/.bin/biome check packages/render/src/canyon-swifts/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/render --project node src/canyon-swifts/pass.test.ts src/frame/passes.test.ts`: **2/2 files, 8/8 PASS** (`cpu.canyon-swifts warm pack: 0.0472 ms raw (0.0472 ms norm, factor=1.00)` vs `< 0.15 ms` budget)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/canyon-swifts/pass.browser.test.ts`: **1/1 file, 3/3 PASS (`173 ms`)** on real Apple Metal 3 Chromium WebGPU (`f16=true, sw=false, drawn=144, calls=1: p50=0.1054 ms p95=0.1062 ms (n=16)`, `0` GPU validation errors, `lastUploadedBytes === 0` steady-state, defaulted Option B `0`-draw exclusion)
