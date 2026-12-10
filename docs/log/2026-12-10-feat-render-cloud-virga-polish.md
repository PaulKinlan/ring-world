# 2026-12-10 — Cloud Virga Pass Polish (`packages/render/src/cloud-virga/**`)

- **Tool / Model:** `antigravity gemini-4-neon` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-cloud-virga-polish`
- **Scope:** `packages/render/src/cloud-virga/{cloud-virga.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (`docs/log/2026-12-10-feat-render-cloud-virga-polish.md`)

## What Changed

1. **Early-Z Preservation & Metal-3-Fast-Math-Safe Finite HDR (`packages/render/src/cloud-virga/cloud-virga.wgsl`):**
   - Replaced all 3 Early-Z-breaking fragment `discard;` statements (`hEnv <= 0.004`, `vEnv <= 0.004`, `alpha <= 0.003`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false` so TBDR / Apple Metal 3 keeps hardware early depth rejection active.
   - Added vertex-stage ordered-range cull (`!(densVis > 0.003) || !(densVis <= 1e20)`) with zero-initialized `VOut` and clamped `f16` varying payloads (`uvDensMie`, `streakInfo`) before `cvf16(...)` conversion.
   - Added `CV_HDR_CAP = 2.4` and Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampCloudVirgaHdr(rgb)` (`(rgb >= 0.0) & (rgb <= 1e20)` mapping `NaN`/negative -> `0`, `> 1e20`/`+Inf` -> `CV_HDR_CAP`, zero `x == x`), plus ordered-range sanitization of `cv.shadeColor.rgb` / `cv.litColor.rgb` and `sunGain`/`ambGain` clamping.

2. **Overflow-Safe Wrap & Canonical O'Neill Option B Parity (`packages/render/src/cloud-virga/placement.ts`):**
   - Exported `CLOUD_VIRGA_HDR_CAP = 2.4`, `cloudVirgaOneillBandPairCount(ring)` (matching `windowBandPairCount` for explicit even/odd `bands >= 2` capped `<= 12` and normalizing omitted/non-finite `bands` on capped trimmed lowercase `'oneill-banded-v1'` -> `3` pairs, Option A / open -> `0`), overflow-safe `wrapCloudVirgaAbsS(pos, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`), and `isVirgaPosInOneillWindow(ring, pos)`.
   - Wired `wrapCloudVirgaAbsS` into `packCloudVirgaInto` and added `lastUploadedBytes` to `CloudVirgaPassStats`.

3. **Pipeline Lifecycle, `hasReadOnlyDepth` Coalescing, `shader-f16 -> f32` Fallback & `0`-Byte Upload Dedup (`packages/render/src/cloud-virga/pass.ts`):**
   - Exported `CLOUD_VIRGA_SHADER_F32_WGSL`, `CLOUD_VIRGA_SHADER_F16_WGSL`, and `buildCloudVirgaShaderWgsl(useF16)`.
   - Hardened `init()` with `.catch` sync fallback + `shader-f16 -> f32` compile fallback (keeping pre-check buffer allocation cleanup consistent with mid-init `destroy()`).
   - Moved `canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` + standalone target/encoder + `!ctx?.view || !ctx.frameUniforms` checks before probing or `writeBuffer`.
   - Froze `lightAtInto` at `0` under `reducedMotion`, wrapped live `animTimeS` via `floorMod(rawTimeS, 3600)`, and added zero-alloc `Uint32Array` `#uploadedUniforms` + `#uploadedStorage` dedup (`lastUploadedBytes === 0` in steady state, reset in `init()`, `destroy()`, and `#recordSkip()`).

4. **Tests (`packages/render/src/cloud-virga/{pass.test.ts,pass.browser.test.ts}`):**
   - Added Node regression tests for zero `discard` / zero `x == x` WGSL guards, `cloudVirgaOneillBandPairCount` even/odd/defaulted/Option-A parity, overflow-safe `wrapCloudVirgaAbsS` / `isVirgaPosInOneillWindow` at `ts0 = 1e305`, `shader-f16 -> f32` fallback, `hasReadOnlyDepth` coalescing, pre-`writeBuffer` target guards, and `0`-byte upload dedup.
   - Added real Apple Metal 3 WebGPU assertions for steady-state `lastUploadedBytes === 0`.

## Verification

- `./node_modules/.bin/biome check packages/render/src/cloud-virga/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/cloud-virga/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 7/7 PASS (`packCloudVirgaInto normalised = 0.01400 ms/frame`)**
- Real Apple Metal 3 Chromium WebGPU (`src/cloud-virga/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`171 ms`, `gpu.cloud-virga 1080p high (f16=true, sw=false, shafts=24, calls=1): p50 = 0.1792 ms, p95 = 0.1856 ms (n=6)`, `0` GPU validation errors, `lastUploadedBytes === 0` steady state)**
