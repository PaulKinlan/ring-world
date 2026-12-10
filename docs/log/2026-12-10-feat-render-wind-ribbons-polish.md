# 2026-12-10 — Wind Ribbons Pass Polish (`packages/render/src/wind-ribbons/**`)

- **Tool / Model:** `antigravity gemini-4-neon` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-wind-ribbons-polish`
- **Scope:** `packages/render/src/wind-ribbons/{wind-ribbons.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (`docs/log/2026-12-10-feat-render-wind-ribbons-polish.md`)

## What Changed

1. **Early-Z Preservation & Metal-3-Fast-Math-Safe Hue-Preserving HDR (`packages/render/src/wind-ribbons/wind-ribbons.wgsl`):**
   - Replaced both Early-Z-breaking fragment `discard;` statements (`acrossSoft <= 0.005`, `alpha <= 0.003`) with `return vec4<f32>(0.0);` under `src-alpha`/`one-minus-src-alpha` blending & `depthWriteEnabled: false`, preserving hardware TBDR Early-Z depth rejection.
   - Added vertex-stage ordered-range cull (`!(fadeAlpha > 0.003) || !(fadeAlpha <= 1e20)`) with zero-initialized `VOut` and clamped `f16` varying payloads (`uvRidgeFade`, `animInfo`).
   - Added `WR_HDR_CAP = 2.4` and Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampWindRibbonsHdr(rgb)` (`(rgb >= 0.0) & (rgb <= 1e20)`, mapping `NaN`/negative -> `0`, `> 1e20`/`+Inf` -> `WR_HDR_CAP`, zero `x == x`), plus ordered-range sanitization of `wr.{laminarColor,ridgeColor,nightColor}.rgb` and `frame.sunColor.rgb`.

2. **Overflow-Safe Wrap & Canonical O'Neill Option B Parity (`packages/render/src/wind-ribbons/placement.ts`):**
   - Exported `WIND_RIBBONS_HDR_CAP = 2.4`, `windRibbonsOneillBandPairCount(ring)` (matching `windowBandPairCount` for explicit even/odd `bands >= 2` capped `<= 12` and normalizing omitted/non-finite `bands` on capped trimmed lowercase `'oneill-banded-v1'` -> `3` pairs, Option A / open -> `0`), overflow-safe `wrapWindRibbonsAbsS(pos, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`), and `isWindRibbonsPosInOneillWindow(ring, pos, halfSpanS)`.
   - Replaced overflow-prone `cam.ts0 * TILE_BASE_M + cam.s` with `wrapWindRibbonsAbsS(cam, C)` in `packWindRibbonsInto`; added `lastCoalesced` and `lastUploadedBytes` to `WindRibbonsPassStats`.

3. **Pre-`writeBuffer` `hasReadOnlyDepth` Coalescing, `shader-f16 -> f32` Fallback & `0`-Byte Upload Dedup (`packages/render/src/wind-ribbons/pass.ts`):**
   - Exported prebuilt `WIND_RIBBONS_SHADER_F16_WGSL` and hardened `init()` with `.catch` sync fallback + `shader-f16 -> f32` compile fallback.
   - Moved `canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` and standalone target/encoder checks to the top of `encode()` before packing or `writeBuffer`, allowing viewless/encoder-less coalesced passes and eliminating wasted `writeBuffer` calls when `beginRenderPass` is absent.
   - Froze `lightAtInto` at `0` under `reducedMotion`, wrapped live `animTimeS` via `floorMod(rawTimeS, 3600)`, and added zero-alloc bit-exact `Uint32Array` `#uploadedUniforms` + `#uploadedStorage` dedup (`stats.lastUploadedBytes === 0` steady state / `reducedMotion`, reset in `init()`, `destroy()`, and `#recordSkip()`).

4. **Tests (`packages/render/src/wind-ribbons/{pass.test.ts,pass.browser.test.ts}`):**
   - Added Node regression tests for zero `discard` / zero `x == x` WGSL guards, `windRibbonsOneillBandPairCount` parity, overflow-safe `wrapWindRibbonsAbsS` / `isWindRibbonsPosInOneillWindow` at `ts0 = 1e305`, `shader-f16 -> f32` fallback, viewless `hasReadOnlyDepth` coalescing, and `0`-byte steady-state `reducedMotion` upload dedup.
   - Added real Apple Metal 3 WebGPU assertion for `stats.lastUploadedBytes === 0` under `reducedMotion`.

## Verification

- `./node_modules/.bin/biome check packages/render/src/wind-ribbons/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/wind-ribbons/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 10/10 PASS (`packWindRibbonsInto CPU norm=0.0490 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`src/wind-ribbons/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`314 ms`, `gpu.wind-ribbons 1080p high (f16=true, sw=false, drawn=85, calls=1, n=4): p50=0.0887 ms p95=0.0887 ms`, `0` GPU errors, `lastUploadedBytes === 0` steady state)**
