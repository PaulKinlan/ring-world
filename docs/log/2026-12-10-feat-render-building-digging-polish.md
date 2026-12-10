# Session Log: `feat-render-building-digging-polish` (PR `#149`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), worker `bank-lip`
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-render-building-digging-polish`
- **Scope:** `packages/render/src/building/{types,batch,building.wgsl,pass,building.test}.ts` + `packages/render/src/digging/{digging.wgsl,pass,pass.test}.ts`

## What changed

### `packages/render/src/building/**`
1. **Overflow-safe O'Neill Option B & arc-delta math (`batch.ts`)**:
   - Exported `wrapBuildingAbsS(pos, circ)` and `safeBuildingDeltaS(from, to, circ)` using `TILE_BASE_M` modular arithmetic so extreme tile indices (`ts0 = 5 * 2 ** 1018`) remain finite instead of overflowing `ts0 * TILE_BASE_M` to `Infinity`.
   - Normalized `ring.generator` with `.trim().toLowerCase() === 'oneill-banded-v1'` in `resolveOptionBPairs` while preserving explicit finite `ring.bands` (e.g. `bands: 0`).
   - Wired both helpers into `isBuildingPosInOneillWindow` and `packBuildingBatchInto`.
2. **Metal-3 fast-math WGSL hardening (`building.wgsl`)**:
   - Upgraded `clampBuildingHdr` to `f32` Metal-3 ordered finite range checks (`>= 0.0 && <= 1e20`, `> 1e20 -> BUILDING_HDR_CAP`) with hue-preserving scaling and zero self-equality NaN idioms (`x == x`).
   - Zero-initialized `dead: VOut` on vertex culls with ordered `approxDistSq` / `distFade` guards (preserving `if (distFade <= 0.01)`).
   - Clamped `sunDir.w` and `sunColor.rgb` before `f16` casts.
3. **Pass lifecycle & upload dedup (`pass.ts`, `types.ts`)**:
   - Added `#initToken`-guarded `shader-f16 -> f32` pipeline compile fallback in `init()` (`usingF16` recovery).
   - Added zero-allocation bit-exact `Uint32Array` `#instanceBuffer` upload deduplication and `stats.lastUploadedBytes` (`0` on steady-state frames, skipped frames, `init()`, and `destroy()`).

### `packages/render/src/digging/**`
1. **Overflow-safe O'Neill Option B, triplanar wrap & arc-delta math (`pass.ts`)**:
   - Exported `wrapDiggingAbsS(pos, circ)` and `safeDiggingDeltaS(from, to, circ)`, normalized trimmed lowercase `'oneill-banded-v1'` in `diggingOneillBandPairCount`, fixed `cloneOrigin` triplanar `tileMod` wrap (`TRIPLANAR_WRAP_M / TILE_BASE_M = 4`), and wired them into `isDiggingPosInOneillWindow`, `distanceSqToCamera`, and `#prepareFrame`.
2. **Metal-3 fast-math WGSL hardening (`digging.wgsl`)**:
   - Upgraded `clampDigHdr` to Metal-3 ordered `[0, 1e20]` + `> 1e20 -> DIGGING_HDR_CAP` with hue-preserving scaling and zero self-equality NaN checks.
   - Clamped `sunDir.w` and `sunColor.rgb` before `hf` (`f16`) casts.
3. **Pass lifecycle & upload dedup (`pass.ts`)**:
   - Added `#initToken`-guarded `shader-f16 -> f32` compile fallback across all 5 digging pipelines in `init()`.
   - Added zero-allocation bit-exact `Uint32Array` `#instanceBuffer` upload deduplication and `stats.lastUploadedBytes` (`0` on steady-state frames, `clearChunks()`, `#releaseGpuResources()`, and `destroy()`).

## Verification
- `biome check packages/render/src/building/ packages/render/src/digging/`: `22` files, `0` issues
- `tsc -p packages/render/tsconfig.json --noEmit`: `0` errors
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `@arcward/render` Node Vitest (`src/building/ src/digging/ src/frame/passes.test.ts`): `6/6` files, `52/52 PASS` (`building WASM 2048 = 0.0350 ms`, `building 1024 = 0.0420 ms`, `digging 32^3 chunk = 0.118 ms`)
- **Real Apple Metal 3 Chromium WebGPU** (`--project chromium-isolated src/building/pass.browser.test.ts src/digging/pass.browser.test.ts`): `2/2` files, `9/9 PASS` (`3.74 s`, `f16=true`, `sw=false`, `0` GPU validation errors; `gpu.building` 1080p `p50=0.1478 ms`, 1440p `p50=0.3231 ms`; `digging` 64-chunk warm encode `0.080 ms`)
- `vite build apps/web`: `2,185` modules (`1.33 s`)
