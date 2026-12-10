# Session Log — 2026-12-09 — Fix #3153 (`HeroLandmarksPass` Grounded to Real `TerrainPass` Heights)

- **Tool / Model:** Antigravity (`antigravity gemini-flash-next`, `@render-terrain`)
- **Branch:** `antigravity/fix-3153-hero-landmarks-real-terrain-height` (from `origin/main` `0f6a70144da09bf41f3e358b92ee81202bc4e794`)
- **Issue:** Closes #3153

## Root Cause & Fix

`HeroLandmarksPass` defaulted to sampling `syntheticHeightAt` rather than real streamed `@arcward/worldgen` terrain heights, causing sculpted 3D arches and obelisks to float above lower terrain or sink inside ridges in live gameplay.

1. **`GpuTileCache` CPU Height Mirror (`packages/render/src/terrain/cache.ts`):**
   - Added a preallocated CPU height array (`#layerHeights` + `#layerHasHeights`) updated inside `uploadLayer(layer, data)` with zero per-upload allocations, invalidated cleanly on `clear()`, `reconfigure()`, and `destroy()`.
   - Added `GpuTileCache.sampleLayerHeight(layer, normS, normU): number | null` implementing bilinear interpolation across the `TILE_HEIGHT_SAMPLES` (`67 x 67`) grid (`1..65` interior texels matching `terrain.wgsl`).
2. **`TerrainPass.sampleResidentHeight` (`packages/render/src/terrain/pass.ts`):**
   - Added public `sampleResidentHeight(ts0, sOffsetM, uM): number | null`, checking resident tiles from finest LOD (`level = 0`) up to `#rootLevel` without allocating heap objects or importing `@arcward/worldgen` (strict Layer-3 isolation, zero extra worker messages).
   - Handles negative/overshooting `sOffsetM`, circumference wrapping (`wrapTs` / `floorMod`), width bounds (`|uM| <= widthM / 2`), and returns `null` when no covering tile is resident yet.
3. **Worker Wiring (`packages/render/src/worker.ts`):**
   - Added `wireTerrainGroundSamplers(passes)` and invoked it in `startRenderWorker`'s `onPasses` callback before forwarding to `hooks.onPasses`, connecting `HeroLandmarksPass.setGroundSampler` to `TerrainPass.sampleResidentHeight` whenever both passes exist while leaving standalone tests/workbenches on `syntheticHeightAt`.
4. **No Mid-Air Fallback on Unloaded Cells (`packages/render/src/hero-landmarks/placement.ts`):**
   - Extended `GroundHeightSampler` return type to `number | null` and updated `packHeroLandmarksInto` to skip cells when the active sampler returns `null` or non-finite (`NaN`) rather than falling back to `syntheticHeightAt`. For boundary neighbor slope queries (`±32 m`), missing neighbor tiles fall back cleanly to center `groundH` so loaded dry terrain tiles stay grounded near tile edges without floating.
   - Scrubbed pre-existing `#8544` IP comments in touched header docstrings (`placement.ts`, `pass.ts`, `pass.test.ts`).

## Verification

- `./node_modules/.bin/biome check`: PASS (`11` files, `0` errors).
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: PASS (`0` errors).
- `./node_modules/.bin/vitest run --root packages/render --project node src/hero-landmarks/ src/terrain/ src/worker.test.ts`: `15/15` files (`114/114` tests) PASS in `1.26s`.
- Real Apple Metal 3 `chromium-isolated --no-file-parallelism` (`3/3` files, `23/23` tests PASS in `8.31s`, `0` GPU errors):
  - `src/hero-landmarks/pass.browser.test.ts`: `4/4` PASS (`481ms`), `p50=0.1153 ms, p95=0.1162 ms (n=16)` (`f16=true, sw=false`), including live `TerrainPass` -> `HeroLandmarksPass` transition (`0` draws before tile preload -> grounded monuments at `140 m` after preload).
  - `src/terrain/pass.browser.test.ts`: `18/18` PASS (`6050ms`).
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`37ms`).
- `node tools/check/src/cli.ts`: `16/16` checks PASS.
- `(cd apps/web && ../../node_modules/.bin/vite build)`: PASS (`1863` modules in `884ms`).
- `#8544` IP scan on all `+` diff lines: `0` hits.
