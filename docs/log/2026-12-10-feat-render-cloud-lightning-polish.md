# 2026-12-10 — Cloud Lightning Pass Polish (`packages/render/src/cloud-lightning/**`)

- **Tool / Model:** `antigravity gemini-4-neon` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-cloud-lightning-polish`
- **Scope:** `packages/render/src/cloud-lightning/{cloud-lightning.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (`docs/log/2026-12-10-feat-render-cloud-lightning-polish.md`)

## What Changed

1. **Early-Z Preservation & Metal-3-Fast-Math-Safe Hue-Preserving HDR (`packages/render/src/cloud-lightning/cloud-lightning.wgsl`):**
   - Replaced all 4 Early-Z-breaking fragment `discard;` statements (`swellGain <= 0.002`, `edgeMask <= 0.003`, `totalBloom <= 0.004`, `maxCh <= 0.0015`) with `return vec4<f32>(0.0);` under additive blending (`one`, `one`) and `depthWriteEnabled: false`, preserving hardware TBDR Early-Z depth rejection with exact zero-contribution output.
   - Added vertex-stage ordered-range cull (`!(swellGain > 0.002) || !(swellGain <= 1e20)`) with zero-initialized `VOut` and finite pre-`f16` varying clamps (`uvSwellWarm`, `cellMeta`).
   - Added `CL_HDR_CAP = 0.34` and Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampCloudLightningHdr(rgb, cap)` (`(rgb >= 0.0) & (rgb <= 1e20)`, mapping `NaN`/negative -> `0`, `> 1e20`/`+Inf` -> `safeCap`, uniformly scaling high peaks by `safeCap / max(peak, 1e-5)`, zero `x == x`), plus ordered-range sanitization of `cl.violetColor.rgb` / `cl.amberColor.rgb`.

2. **Overflow-Safe Wrap, Canonical O'Neill Option B Parity & True `reducedMotion` Freeze (`packages/render/src/cloud-lightning/placement.ts`):**
   - Exported `cloudLightningOneillBandPairCount(ring)` (matching `windowBandPairCount` for explicit even/odd `bands >= 2` capped `<= 12` and normalizing omitted/non-finite `bands` on capped trimmed lowercase `'oneill-banded-v1'` -> `3` pairs, Option A / open -> `0`), overflow-safe `wrapCloudLightningAbsS(pos, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`), and `isCloudLightningPosInOneillWindow(ring, pos, halfWidthM)`.
   - Wired `wrapCloudLightningAbsS` and `cloudLightningOneillBandPairCount` into `packCloudLightningInto` (including cache key parity and non-finite `camS`/`camU`/`widthM` guards).
   - Fixed `lightAtInto` to receive frozen `CLOUD_LIGHTNING_REDUCED_MOTION_TIME_S` under `reducedMotion` (preventing live `timeS` drift) and wrapped live `animTimeS` via `floorMod(timeS, 86_400)`.

3. **Pipeline Fallback, Coalescing Guard & `0`-Byte Upload Dedup (`packages/render/src/cloud-lightning/pass.ts`):**
   - Exported prebuilt `CLOUD_LIGHTNING_SHADER_F16_WGSL` and hardened `init()` with `.catch` sync fallback + `shader-f16 -> f32` compile fallback.
   - Moved `!ctx.encoder` inside the standalone guard so coalesced draws (`shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth)`) no longer require `ctx.encoder`.
   - Added zero-alloc bit-exact `Uint32Array` `#uploadedUniforms` + `#uploadedInstances` deduplication and public `lastUploadedBytes` (`0` bytes in steady state / `reducedMotion`, reset in `init()`, `destroy()`, and on skipped frames).

4. **Tests (`packages/render/src/cloud-lightning/{pass.test.ts,pass.browser.test.ts}`):**
   - Added Node regression tests for zero `discard` / zero `x == x` WGSL guards, `cloudLightningOneillBandPairCount` parity, overflow-safe `wrapCloudLightningAbsS` / `isCloudLightningPosInOneillWindow` at `ts0 = 1e305`, `shader-f16 -> f32` fallback, encoder-less coalesced draws, and `0`-byte steady-state `reducedMotion` upload dedup.
   - Added real Apple Metal 3 WebGPU assertion for `lastUploadedBytes === 0` under `reducedMotion`.

## Verification

- `./node_modules/.bin/biome check packages/render/src/cloud-lightning/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/cloud-lightning/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 12/12 PASS (`warm CPU packCloudLightningInto: normalised=0.0122 ms/frame`)**
- Real Apple Metal 3 Chromium WebGPU (`src/cloud-lightning/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`210 ms`, `1080p high warm encode: normalised=0.050 ms, f16=true, cells=32, cacheHit=true, scanned=0, software=false`, `0` GPU validation errors, `lastUploadedBytes === 0` steady state)**
