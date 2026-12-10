# 2026-12-10 — Rim Spires Pass Polish (`packages/render/src/rim-spires/**`, `?flags=rim-spires`, order `258`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, 🏆 Milestone PR `#140`)
**Branch:** `antigravity/feat-render-rim-spires-polish`

## Summary

Hardened `RimSpiresPass` (`?flags=rim-spires`, order `258` — Niven Ringworld 1,600 km rim-wall containment buttresses, jagged dredged spill-mountain spires & sunlit stratospheric cloud-shelf caps) for Metal 3 fast-math safety, zero WebGPU globals in Node, overflow-safe `ts0` wrapping, `shader-f16 -> f32` pipeline compilation fallback, pre-`writeBuffer` target guards, isolated `groundSampler` error handling, and `0`-byte steady-state `reducedMotion` upload deduplication.

## Changes

1. **`packages/render/src/rim-spires/placement.ts`:**
   - Exported overflow-safe `wrapRimSpiresAbsS(ts0, s, C)` using modular tile counts (`TILE_BASE_M`) and `deltaWrapped(camAbsS, centerS, C)`, preventing float64 precision loss on huge `ts0` values (`1e12+`) and removing `(tsB - tsA) * TILE_BASE_M`.
   - Guarded `rimSpireRingSeedToU32(seed: unknown)` against non-bigint/missing `ring.seed`.
   - Added `lastUploadedBytes: number` and `lastUsedF16: boolean` telemetry fields to `RimSpiresPassStats`.
2. **`packages/render/src/rim-spires/rim-spires.wgsl`:**
   - Added `const RS_MAX_HDR: f32 = 16.0;` and Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampRimSpiresHdr(rgb, maxHdr)` replacing bare `max(finalCol, 0.0)` so `NaN`/`+Inf`/negative values never poison the HDR render target.
   - Zero-initialized every `VOut` varying before the early cloud-cull vertex return.
   - Sanitized `albedo`, `frame.sunDir.w`, `frame.sunColor.rgb`, and `rsParams.atmoTint.rgb` via ordered comparisons `>= 0.0` + `min(..., 16/64)` before `rs_v3` (`f16`) casts and shading.
3. **`packages/render/src/rim-spires/pass.ts`:**
   - Replaced every bare `GPUShaderStage.*` / `GPUBufferUsage.*` global reference with spec-exact numeric bitflags (`0x1..0x80`) so Node tests run cleanly without WebGPU globals.
   - Exported prebuilt `RIM_SPIRES_SHADER_F16_WGSL` alongside `RIM_SPIRES_SHADER_WGSL`.
   - Added automatic `shader-f16 -> f32` pipeline compilation fallback in `init()` with full teardown on failure and post-allocation `#initToken` guard.
   - Added `lastUploadedBytes` and `lastUsedF16` mirrors (updated on both `this.stats` and `this`, reset cleanly in `init()` and `destroy()`).
   - Moved `!ctx?.view`, `coalesced`, and standalone `colorView`/`depthView`/`encoder.beginRenderPass` checks strictly BEFORE `writeBuffer` calls.
   - Wrapped `this.#groundSampler(pos)` in `try/catch` so throwing samplers never abort `encode()`.
   - Upgraded `camAbsS` in `encode()` to `wrapRimSpiresAbsS(...)`.
   - Added zero-alloc `#lastUploadedInstances` deduplication alongside `#lastUploadedParams` (`lastUploadedBytes === 0` on unchanged steady-state `reducedMotion` frames, skipping up to `8 KiB` of `writeBuffer` per frame).
4. **`packages/render/src/rim-spires/pass.test.ts` & `pass.browser.test.ts`:**
   - Removed mock `GPUShaderStage`/`GPUBufferUsage` globals in `beforeAll` and explicitly set both to `undefined` to prove zero WebGPU global dependencies.
   - Added unit coverage for `RIM_SPIRES_SHADER_F16_WGSL` / `clampRimSpiresHdr` / `RS_MAX_HDR`, overflow-safe `wrapRimSpiresAbsS` at `1e9` wrap cycles + non-bigint `seed`, `shader-f16 -> f32` compile fallback, `0`-byte steady-state `reducedMotion` upload deduplication, pre-`writeBuffer` missing standalone target skip, and throwing `groundSampler` isolation.
   - Added real WebGPU browser assertions for `pass.stats.lastUploadedBytes === 0` on steady-state `reducedMotion` and `pass.stats.lastUsedF16 === pass.usesShaderF16`.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/rim-spires/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/rim-spires/pass.test.ts src/frame/passes.test.ts`: **2/2 files, 7/7 PASS (`1.09 s`)**
  - `[rim-spires] CPU pack: ms=0.0385 normalised=0.0385 (factor=1.00)` (budget `<= 0.20 ms`, 10x CI cap `2.0 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/rim-spires/pass.browser.test.ts` (real Apple Metal 3 WebGPU): **1/1 file, 3/3 PASS (`200 ms`, `0` GPU validation errors)**
  - `[rim-spires] gpu.rim-spires 1920x1080 high (f16=true, sw=false, drawn=50, calls=1): p50=0.1870 ms p95=0.1901 ms (n=16)` (`< 0.6 ms` hardware cap; `lastUploadedBytes === 0` steady-state; `lastUsedF16 === true`)
