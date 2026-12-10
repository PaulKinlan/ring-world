# 2026-12-10 — Craft Slipstream Pass Polish (`packages/render/src/craft-slipstream/**`, `?flags=craft-slipstream`, order `346`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, PR `#144`)
**Branch:** `antigravity/feat-render-craft-slipstream-polish`

## Summary

Hardened `CraftSlipstreamPass` (`?flags=craft-slipstream`, order `346` — curved wingtip slipstream ribbons & Mach boost shock rings) with dual `shader-f16` + `f32` support and automatic compile fallback, Metal 3 fast-math `NaN`/`+Inf`-safe hue-preserving HDR capping, overflow-safe `safeSlipstreamDeltaS` seam wrapping, zero-alloc `resultOut`, true `reducedMotion` `uniformOut[1] = 0` freeze, coalescing without standalone `ctx.encoder`, and independent `0`-byte steady-state uniform + storage upload deduplication.

## Changes

1. **`packages/render/src/craft-slipstream/slipstream.ts`:**
   - Exported `CRAFT_SLIPSTREAM_MAX_HDR = 2.5`, `MutableCraftSlipstreamPackResult`, and overflow-safe `safeSlipstreamDeltaS(from, to, circM)` (exact `deltaPosS` on canonical quantised rings + modular `TILE_BASE_M` fallback for non-quantised cylinder circumferences and extreme `ts0`).
   - Added optional `resultOut` parameter to `packCraftSlipstreamInto` so `pass.ts` packs with zero per-frame allocations while direct callers never alias.
   - Froze `uniformOut[1] = reducedMotion ? 0 : floorMod(safeTime, 3_600)` so steady-state `reducedMotion` frames are byte-identical (`0`-byte upload skip) and live phase never drifts in `f32`.
2. **`packages/render/src/craft-slipstream/slipstream.wgsl`:**
   - Added `cs_f`/`cs_vec3` (`shader-f16` + `f32`) with ordered `>= 0.0` + `min(..., 64.0)` `in.color` sanitization before `f16` casts.
   - Added `const CS_MAX_HDR: f32 = 2.5;` and Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampCraftSlipstreamHdr(rgb, CS_MAX_HDR)` across both Mach shock-ring and wingtip ribbon fragment outputs.
3. **`packages/render/src/craft-slipstream/pass.ts`:**
   - Exported `buildCraftSlipstreamShaderWgsl(useF16)` and `CRAFT_SLIPSTREAM_SHADER_F16_WGSL`.
   - Added generation-guarded `shader-f16 -> f32` pipeline compilation fallback + post-`createBuffer` `#initToken` guard, plus `usingF16`, `lastUsedF16`, and `lastUploadedBytes` telemetry (reset cleanly in `init()` and `destroy()`).
   - Fixed coalescing guard to resolve `shared` & `sharedPipe` BEFORE requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass`.
   - Added independent zero-alloc `Uint32Array` `#lastUploadedUniforms` and `#lastUploadedStorage` deduplication (uploading only `activeNodes * 32 B` when dirty, and **`0` bytes** on steady-state `reducedMotion` frames).
4. **`packages/render/src/craft-slipstream/pass.test.ts` & `pass.browser.test.ts`:**
   - Added Node unit coverage for `shader-f16`/`f32` WGSL parity, `clampCraftSlipstreamHdr`, `safeSlipstreamDeltaS` on non-quantised circumferences & `ts0 = 1e15`, zero-alloc `resultOut`, coalescing without `ctx.encoder`, `shader-f16 -> f32` fallback, and `0`-byte steady-state upload deduplication.
   - Added real Apple Metal 3 WebGPU assertions for `pass.lastUploadedBytes === 0` under steady-state `reducedMotion` and `pass.lastUsedF16 === pass.usingF16`.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/craft-slipstream/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/craft-slipstream/pass.test.ts src/frame/passes.test.ts`: **2/2 files, 7/7 PASS (`1.20 s`)**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft-slipstream/pass.browser.test.ts` (real Apple Metal 3 WebGPU): **1/1 file, 1/1 PASS** (`0` GPU validation errors; `CS_HW_DEPTH=1` parity `<= 2` channel diff; `lastUploadedBytes === 0` steady-state; `lastUsedF16 === usingF16`)
