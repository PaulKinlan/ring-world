# Log: M2/M3 Volume 26-Generator Dispatch, Unbreakable Option B Glass-Hull Foundation & Curated Subsurface Profiles

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-worldgen-volume-26gen`

## Summary
Fixed two live voxel-digging defects affecting non-default world generators and O'Neill Option B (`3L+3W`) cylinders, and added full `26/26` curated subsurface geology profiles inside `packages/worldgen/src/volume/**`:

1. **Non-default `WorldGenerator` dispatch across `volume/`** (`wasm/runtime.ts`, `column-cache.ts`, `field.ts`):
   - `evalHeightNormalisedFast`, `evalHeightFast`, `evalMaterialFast`, `getColumnSlice`, `ensureColumnSurfaceMat`, and `fillPaddedChunk` apron evaluation previously bypassed `resolveNonDefaultGenerator(ctx.spec)` and evaluated canonical `'ring-v1'` terrain/materials on all 25 custom worlds.
   - All volume queries (`baseDensityAt`, `sampleDensityAt`, `sampleVolumeInto`, `fillPaddedChunk`, `groundWithVolume`, `raycastVolume`, `VolumeStore.applyBrush`) now dispatch cleanly to the active `WorldGenerator` while keeping canonical `'ring-v1'` (`resolveNonDefaultGenerator === null`) bit-exact with its existing WAT/WASM path.
2. **Unbreakable O'Neill Option B `3L+3W` glass-hull foundation lock** (`foundation.ts`, `wasm/runtime.ts`, `column-cache.ts`, `field.ts`):
   - Pristine/weathered Option B cylinders have `ctx.foundationBandM === 0`, so `baseFoundationHeightAt` / `evalBaseFoundationWasm` previously allowed digging straight through recessed `-8 m` glass glazing bays and mullions, and `ensureColumnSurfaceMat` mapped `-8 m` glass decks to `sand`.
   - Option B glass bays and mullions (`resolveVolumeOptionBBandPairs(ctx.spec) > 0` with `material === ctx.materialIds.foundation`) now lock `foundationHeightAt === groundH` with `0-ULP` TS/WASM parity and remain classified as `foundation` while Option B land strips stay freely diggable.
3. **`26/26` curated subsurface profiles & multi-tile Option B helpers** (`volume/profiles.ts`, `volume/index.ts`, `volume/profiles.test.ts`):
   - Exported `GENERATOR_SUBSURFACE_PROFILES`, `VOLUME_PROFILE_GENERATORS`, `hasCuratedSubsurfaceProfile`, `resolveSubsurfaceProfile`, `resolveSubsurfaceProfileForSpec`, `DEFAULT_VOLUME_OPTION_B_BAND_PAIRS`, `resolveVolumeOptionBBandPairs`, `isVolumePhaseInOptionBWindow`, and `isVolumePosInOneillOptionBWindow` (prototype-key safe via `Object.hasOwn`, deterministic neutral `27+` fallback).

## Verification
- `./node_modules/.bin/biome check packages/worldgen/src/volume/`: **19 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run packages/worldgen/src/volume/`: **4/4 files, 33/33 PASS** (including `profiles.test.ts` `5/5`, `guards.test.ts` `11/11`, `wasm.test.ts` `5/5`, `volume.test.ts` `12/12`)
  - `[volume-profiles] 4000 lookups: 0.461 ms (runner=1.00, budget 2.0 ms)`
  - `[volume-wasm] fill34x8: 12.39x, height100: 9.02x (0-ULP TS/WASM parity)`
  - `[m2-digging-volume] untouchedSample=1.02 us vs heightAt+materialAt=1.07 us (zero overhead on ring-v1)`
