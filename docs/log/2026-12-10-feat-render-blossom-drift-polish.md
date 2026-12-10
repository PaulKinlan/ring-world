# 2026-12-10 — Blossom Drift Pass Polish (`packages/render/src/blossom-drift/**`)

- **Agent:** `antigravity gemini-4-neon` (`waterfalls`)
- **Branch:** `antigravity/feat-render-blossom-drift-polish`
- **Scope (`6` files):**
  - `packages/render/src/blossom-drift/blossom-drift.wgsl`
  - `packages/render/src/blossom-drift/placement.ts`
  - `packages/render/src/blossom-drift/pass.ts`
  - `packages/render/src/blossom-drift/pass.test.ts`
  - `packages/render/src/blossom-drift/pass.browser.test.ts`
  - `docs/log/2026-12-10-feat-render-blossom-drift-polish.md`

## Changes
1. **`blossom-drift.wgsl`:**
   - Replaced all three Early-Z-breaking `discard;` statements (`vis <= 0.005`, sakura petal `r2 >= 1.0`, golden leaf `r2 >= 1.0`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false` (`one / one-minus-src-alpha`), and added vertex-stage `vis <= 0.005` cull with zero-initialized varyings.
   - Added Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampBlossomDriftHdr(rgbIn, capIn)` (`BD_HDR_CAP = 0.85`) to both sakura petal and golden leaf outputs (previously unclamped), clamped packed `f16` varyings to `[0, 1]`, and pre-clamped `bdParams.lighting.xyz` to `[0, 64]`.
2. **`placement.ts`:**
   - Exported `BLOSSOM_DRIFT_HDR_CAP = 0.85`, `blossomDriftOneillBandPairCount(ring)` (handling explicit even/odd `bands >= 2`, defaulted capped `oneill-banded-v1` with omitted/non-finite `bands` -> `3`, Option A `bands <= 1` and open `'rim'` rings -> `0`), and zero-alloc multi-tile `isBlossomPosInOneillWindow(ring, pos)`.
   - Evaluated window strip phase directly against `blossomDriftOneillBandPairCount(ring)` so defaulted `oneill-banded-v1` cylinders strictly exclude glass window strips with `0` draws.
   - Expanded `BlossomDriftScratch` cache key to include `widthM`, `ceilingM`, `bandPairs`, and trimmed lowercase `generator`; guarded non-finite `camAbsS`/`camU`; added `lastUsedF16` and `lastUploadedBytes` to `BlossomDriftPassStats`.
3. **`pass.ts`:**
   - Exported prebuilt `BLOSSOM_DRIFT_SHADER_F16_WGSL`, `deviceHasShaderF16`, `BLOSSOM_DRIFT_PASS_ORDER`, `BLOSSOM_DRIFT_HDR_CAP`, `BlossomDriftPassOptions`, and options-capable `createBlossomDriftPass(opts?)` (`default === createBlossomDriftPass`).
   - Fixed the coalesced-pass guard bug that previously required standalone `colorView`/`depthView`/`encoder` even when `sharedColorPass` was present and missed `shared.hasReadOnlyDepth`: `encode()` now checks `coalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` and requires standalone targets only when `!coalesced`, strictly before probing or `writeBuffer`.
   - Hardened `init()` with `.catch` sync fallback + `f16 -> f32` fallback; froze `lightAtInto` timestamp to `BLOSSOM_DRIFT_FROZEN_TIME_S` under `reducedMotion`; replaced negative-prone `safeTimeS % 4096` with `floorMod(safeTimeS, 4096)`; added zero-alloc `#uploadedInstances` deduplication alongside params dedup (`lastUploadedBytes === 0` on unchanged steady-state frames, reset cleanly in `init()`/`destroy()`).

## Measurements & Verification
- `./node_modules/.bin/biome check packages/render/src/blossom-drift/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/render --project node src/blossom-drift/pass.test.ts src/frame/passes.test.ts`: **2/2 files, 7/7 PASS** (`[blossom-drift] CPU warm pack: ms=0.0166 normalised=0.0166 (factor=1.00)` vs `< 0.25 ms` budget)
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/blossom-drift/pass.browser.test.ts`: **1/1 file, 3/3 PASS (`161 ms`)** on real Apple Metal 3 Chromium WebGPU (`f16=true, sw=false, drawn=179, calls=1: p50=0.1032 ms p95=0.1514 ms (n=16)`, `0` GPU validation errors, `lastUploadedBytes === 0` steady-state, defaulted Option B `0`-draw exclusion)
