# 2026-12-09 — Fix #2016: worldgen/terrain `layers.ts` and `tile.ts` guards

**Agent:** Antigravity (`gemini-4-neon`, swarm `bank-lip`)  
**Issue:** #2016  
**Branch:** `antigravity/fix-2016-worldgen-terrain-layers-tile-guards`

## What changed
- `packages/worldgen/src/terrain/layers.ts`:
  - Added zero-allocation `assertValidContext()` and `normaliseTsS()` used by `baseHeightAt()`, `heightAt()`, `groundAndWaterAt()`, and `materialAt()`: sanitizes non-finite `ts0`/`s`/`u` inputs, validates positive finite `ctx.tilesAround0`/`invTilesAround0`/`invHalfWidthM` (`RangeError` on degenerate contexts), and wraps `carry` and `ts0` modulo `ctx.tilesAround0` before addition so huge finite coordinates (`1.79e308`, `1e308`) cannot overflow `nTs0 + carry` to `Infinity -> NaN`.
  - Updated `materialAt()` to normalise `(ts0, s)` once ahead of `±1 m` central differences (preventing `s + 1 === s` slope collapse at `|s| >= 2^53`) and added an overflow-safe `dhypot` slope fallback.
  - Guarded `evalRimScale(NaN)` (`0`), `evalRimScale(+Infinity)` (`1`), `evalRimHeight(uAbs, NaN)`, `snowLineForUAbs(NaN)` (`1100`), `snowLineForUAbs(+Infinity)` (`650`), `omittedOctaveBound()`, `evalBaseHeightNormalisedTs()`, and `sampleCoarse()` against non-finite inputs and missing `provinceStyles` entries.
- `packages/worldgen/src/terrain/tile.ts`:
  - Validated `ctx` and `key` (`RangeError` instead of `TypeError`) and finite positive `tilesAround0 >= step` / `invTilesAround0` / `invHalfWidthM` (`RangeError` instead of `NaN` grids).
  - Added overflow-safe `dhypot` slope fallback and finite `minH`/`maxH` fallback.
- `packages/worldgen/src/terrain/base-height.test.ts`:
  - Added TDD regression tests covering carry overflow, large-`s` `materialAt` normalisation, non-finite inputs, rim/snowline/coarse `NaN`/`Infinity`, and null/degenerate `RingContext`/`TileKey`.

## Verification
- TDD: before patching, `base-height.test.ts` failed on non-finite `baseHeightAt` returning `NaN`.
- After patching:
  - `@arcward/worldgen` `vitest run src/terrain/{base-height,golden,seam,wasm,wasm-scalar}.test.ts`: PASS
  - `@arcward/worldgen` `tsc --noEmit`: PASS
  - `biome check packages/worldgen/src/terrain/{layers.ts,tile.ts,base-height.test.ts}`: PASS
  - `node tools/check/src/cli.ts`: PASS
