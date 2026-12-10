# 2026-12-10 — Sea Smoke Pass Polish (`?flags=sea-smoke`, Milestone `#130`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
**Branch:** `antigravity/feat-render-sea-smoke-polish`
**Owned scope:** `packages/render/src/sea-smoke/**` + this log file.

## What was fixed
1. **Early-Z premultiplied zero output, guarded `viewRay` normalization & hue-preserving `f32` HDR cap (`packages/render/src/sea-smoke/sea-smoke.wgsl`):**
   - Replaced `discard;` (`alpha <= 0.002`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false`, preserving Metal TBDR Early-Z.
   - Replaced bare `normalize(vec3<f32>(...))` in `fsMain` with `rawRay / max(1e-4, length(rawRay))`.
   - Replaced channel-independent `min(rawRgb, vec3<f32>(hdrCap, hdrCap, hdrCap))` with `const SS_HDR_CAP: f32 = 0.30;` and Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampSeaSmokeHdr(rgbIn, capIn)`.
   - Added `vsMain` `distFade <= 0.002` culling and bounded clamps on all `ssf16` varyings (`distFade`, `curlFreq`, `attrib`).
2. **Defaulted O'Neill Option B exclusion, cache key hardening & generator normalization (`packages/render/src/sea-smoke/placement.ts`):**
   - Exported `seaSmokeOneillBandPairCount(ring)` (even `6 -> 3`, odd `3 -> 3`, defaulted omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1` -> `3`, Option A `bands <= 1` / open rings -> `0`) and zero-alloc multi-tile `isSeaSmokePosInOneillWindow(ring, pos, halfSpanM?)`.
   - Hardened `SeaSmokeCellCache` to key on `ring.seed`, `circumferenceM`, `widthM`, `ends`, `seaSmokeOneillBandPairCount(ring)`, and normalized `generator` in addition to ring reference.
   - Normalized `ring.generator` to trimmed lowercase in `seaSmokeBiomeMode`, guarded non-finite `circumferenceM`/`widthM`/`camS`/`camU` in `packSeaSmokeInto`, and added `lastUploadedBytes` to `SeaSmokePassStats`.
3. **Read-only depth coalescing fix, frozen `reducedMotion` lighting & `0`-byte upload deduplication (`packages/render/src/sea-smoke/pass.ts`):**
   - Evaluated `canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` BEFORE requiring standalone `ctx.colorView`/`ctx.depthView`/`ctx.encoder.beginRenderPass`, fixing coalesced callers that omit standalone views.
   - Added prebuilt `SEA_SMOKE_SHADER_F16_WGSL`, `SEA_SMOKE_HDR_CAP` re-export, `deviceHasShaderF16(device)`, and `.catch` fallback to sync `createRenderPipeline`.
   - Froze `lightAtInto` timestamp to `0` under `reducedMotion`, wrapped live `animTimeS` via `floorMod(ctx.timeS, 3600)` (no negative `%` on negative timestamps), and added zero-alloc `#uploadedUniforms`/`#uploadedInstances` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion`).

## Verification & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/render/src/sea-smoke/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/sea-smoke/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 6/6 PASS (`warm CPU packSeaSmokeInto = 0.0113 ms/frame`, budget `< 0.20 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`src/sea-smoke/pass.browser.test.ts`): **2/2 PASS (`214 ms`, `gpu.sea-smoke 1080p high (f16=true, sw=false, drawn=64, calls=1): p50 = 0.2539 ms, p95 = 0.2605 ms (n=6)`, `0` GPU validation errors, `lastUploadedBytes === 0` on steady-state `reducedMotion`, defaulted Option B `0`-draw exclusion)**
