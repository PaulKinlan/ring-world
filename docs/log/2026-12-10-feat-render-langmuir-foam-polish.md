# 2026-12-10 — Langmuir Foam Pass Polish (`?flags=langmuir-foam`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
**Branch:** `antigravity/feat-render-langmuir-foam-polish`
**Owned scope:** `packages/render/src/langmuir-foam/**` + this log file.

## What was fixed
1. **Early-Z premultiplied zero output & hue-preserving `f32` HDR cap (`packages/render/src/langmuir-foam/langmuir-foam.wgsl`):**
   - Replaced `discard;` (`alpha <= 0.002`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false` (`one / one-minus-src-alpha`), preserving Metal TBDR Early-Z.
   - Replaced channel-independent `f16` `min(rawRgb, lfvec3(hdrCap))` with `const LF_HDR_CAP: f32 = 0.36;` and Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampLangmuirFoamHdr(rgbIn, capIn)` at fragment exit.
   - Clamped `foamLit` and `specLit` to `[0, 64]` before `lfvec3(...)` cast and cleanly zero-initialized all `VsOut` fields on `alphaGain <= 0.004` cull.
2. **Defaulted O'Neill Option B exclusion, cache key hardening & generator normalization (`packages/render/src/langmuir-foam/placement.ts`):**
   - Exported `langmuirFoamOneillBandPairCount(ring)` (even `6 -> 3`, odd `3 -> 3`, defaulted omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1` -> `3`, Option A `bands <= 1` / open rings -> `0`) and zero-alloc multi-tile `isLangmuirFoamPosInOneillWindow(ring, pos, halfSpanM?)`.
   - Hardened `LangmuirFoamCellCache` to key on `ring.seed`, `circumferenceM`, `widthM`, `ends`, `langmuirFoamOneillBandPairCount(ring)`, and normalized `generator` in addition to ring reference.
   - Normalized `ring.generator` to trimmed lowercase in `isLangmuirFoamAridBiome`, guarded non-finite inputs in `resolveLangmuirWindInto` & `packLangmuirFoamInto`, and added `lastUploadedBytes` to `LangmuirFoamPassStats`.
3. **Pre-`writeBuffer` coalescing/standalone guard, frozen `reducedMotion` lighting & `0`-byte upload deduplication (`packages/render/src/langmuir-foam/pass.ts`):**
   - Evaluated `canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` and standalone `colorView`/`depthView`/`encoder.beginRenderPass` BEFORE packing or `writeBuffer` (fixing both coalesced callers omitting standalone views and standalone missing-`beginRenderPass` callers writing buffers before skipping).
   - Exported `LANGMUIR_FOAM_HDR_CAP`, prebuilt `LANGMUIR_FOAM_SHADER_F16_WGSL`, `deviceHasShaderF16`, and added `.catch` sync pipeline fallback.
   - Froze `lightAtInto` timestamp to `0` under `reducedMotion`, wrapped live `animTimeS` via `floorMod(ctx.timeS, 3600)` (no negative `%`), and added zero-alloc `#uploadedUniforms`/`#uploadedInstances` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion`).

## Verification & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/render/src/langmuir-foam/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/langmuir-foam/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 6/6 PASS (`warm CPU packLangmuirFoamInto = 0.0188 ms/frame`, budget `< 0.20 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`src/langmuir-foam/pass.browser.test.ts`): **2/2 PASS (`172 ms`, `gpu.langmuir-foam 1080p high (f16=true, sw=false, drawn=96, calls=1): p50 = 0.1659 ms, p95 = 0.1684 ms (n=6)`, `0` GPU validation errors, `lastUploadedBytes === 0` on steady-state `reducedMotion`, defaulted Option B `0`-draw exclusion)**
