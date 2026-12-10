# 2026-12-10 — Valley Inversion Pass Polish (`packages/render/src/valley-inversion/**`)

- **Tool / Model:** `antigravity gemini-4-neon` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-valley-inversion-polish`
- **Scope:** `packages/render/src/valley-inversion/{valley-inversion.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (`docs/log/2026-12-10-feat-render-valley-inversion-polish.md`)

## What Changed

1. **Early-Z Preservation & Metal-3-Fast-Math-Safe Hue-Preserving HDR (`packages/render/src/valley-inversion/valley-inversion.wgsl`):**
   - Replaced both Early-Z-breaking fragment `discard;` statements (`env <= 0.01`, `density <= 0.015`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false`, preserving hardware TBDR Early-Z depth rejection.
   - Added vertex-stage ordered-range cull (`!(intensityFade > 0.01) || !(intensityFade <= 1e20)`) with zero-initialized `VOut` and clamped `f16` varying payloads (`uvFadePhase`, `scatterInfo`).
   - Added `VI_HDR_CAP = 0.32` and Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampValleyInversionHdr(rgb, cap)` (`(rgb >= 0.0) & (rgb <= 1e20)`, mapping `NaN`/negative -> `0`, `> 1e20`/`+Inf` -> `safeCap`, scaling high luminance uniformly by `safeCap / max(peak, 1e-5)`, zero `x == x`), plus ordered-range sanitization of `vi.silverColor.xyz` / `vi.goldColor.xyz` before `vivec3` (`f16`) cast.

2. **Overflow-Safe Wrap & Canonical O'Neill Option B Parity (`packages/render/src/valley-inversion/placement.ts`):**
   - Exported `valleyInversionOneillBandPairCount(ring)` (matching `windowBandPairCount` for explicit even/odd `bands >= 2` capped `<= 12` and normalizing omitted/non-finite `bands` on capped trimmed lowercase `'oneill-banded-v1'` -> `3` pairs, Option A / open -> `0`), overflow-safe `wrapValleyInversionAbsS(pos, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`), and `isValleyInversionPosInOneillWindow(ring, pos, halfSpanM)`.
   - Normalized trimmed lowercase `ring.generator` in `valleyInversionSkipReason` before checking `ARID_GENERATORS`, guarded non-finite `camS`/`camU`/`circ`/`widthM` in `packValleyInversionInto`, and added `lastUploadedBytes` to `ValleyInversionPassStats`.

3. **`hasReadOnlyDepth` Coalescing, `shader-f16 -> f32` Fallback & `0`-Byte Upload Dedup (`packages/render/src/valley-inversion/pass.ts`):**
   - Exported prebuilt `VALLEY_INVERSION_SHADER_F16_WGSL` and hardened `init()` with `.catch` sync fallback + `shader-f16 -> f32` compile fallback (keeping buffer creation after stale-init cancellation check).
   - Updated coalescing to accept `shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth)` and moved `!ctx.depthView` inside the standalone guard so viewless/encoder-less coalesced passes succeed cleanly.
   - Switched `camS` to overflow-safe `wrapValleyInversionAbsS`, froze `lightAtInto` at `0` under `reducedMotion`, wrapped live `animTimeS` via `floorMod(ctx.timeS, 3600)`, and added zero-alloc bit-exact `Uint32Array` `#uploadedUniforms` + `#uploadedInstances` dedup (`stats.lastUploadedBytes === 0` in steady state / `reducedMotion`, reset in `init()`, `destroy()`, and `#recordSkip()`).

4. **Tests (`packages/render/src/valley-inversion/{pass.test.ts,pass.browser.test.ts}`):**
   - Added Node regression tests for zero `discard` / zero `x == x` WGSL guards, `valleyInversionOneillBandPairCount` parity, overflow-safe `wrapValleyInversionAbsS` / `isValleyInversionPosInOneillWindow` at `ts0 = 1e305`, `shader-f16 -> f32` fallback, viewless `hasReadOnlyDepth` coalescing, and `0`-byte steady-state `reducedMotion` upload dedup.
   - Added real Apple Metal 3 WebGPU assertion for `stats.lastUploadedBytes === 0` under `reducedMotion`.

## Verification

- `./node_modules/.bin/biome check packages/render/src/valley-inversion/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/valley-inversion/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 8/8 PASS**
- Real Apple Metal 3 Chromium WebGPU (`src/valley-inversion/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`172 ms`, `gpu.valley-inversion 1080p high (f16=true, sw=false, drawn=17, calls=1): p50 = 0.2278 ms, p95 = 0.2367 ms (n=6)`, `0` GPU validation errors, `lastUploadedBytes === 0` steady state)**
