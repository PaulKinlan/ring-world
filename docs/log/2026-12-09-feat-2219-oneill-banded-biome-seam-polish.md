# Session Log: O'Neill Banded & Habitat Seam Polish (`#2219`)

- **Tool / Model:** Antigravity (`render-taa` swarm worker)
- **Date:** 2026-12-09
- **Issue / Refs:** `Refs #2219` (O'Neill Cylinder Habitability & Banded Biome Seam Polish)
- **Branch:** `antigravity/feat-2219-oneill-banded-biome-seam-polish`

## 1. Audit Summary

Audited `packages/worldgen/src/generators/oneill-banded-v1.ts`, `packages/worldgen/src/generators/oneill-habitat-v1.ts`, `packages/worldgen/src/generators/wasm/runtime.ts`, and `packages/worldgen/src/generators/wasm/oneill-kernel.wat` across window-strip border cliffs, end-cap foothill tapers, non-PoT coarse LOD wrapping, coastline continuity at `bands = 2, 4, 6, 8, 12` (`?ends=caps&bands=N`), and `NaN` / large-coordinate precision edge cases:

1. **End-cap retaining-wall seam cliff (`12.0 m` tear):**
   In `oneill-banded-v1.ts`, the window side added `capSill = smoothstep(0.92, 1.0, Math.abs(uNorm)) * 12.0` (`+2.5 m` -> `+14.5 m` at `|uNorm| = 1`), while the land-side `shoulderShelf` omitted `capSill` (`+2.5 m` at `edgeDist = 0`). Near both end caps (`0.92 < |uNorm| <= 1.0`), this created an abrupt `12.0 m` cliff step across the `phase = 0.0 / 0.5` land/window border.
2. **Retaining-wall curb submersion & underwater `rock` coastline bug:**
   Previously `interiorT = smoothstep(0.0, LAND_SHOULDER_PHASE, edgeDist)` blended immediately toward `rawLandH` inside `[0, BAND_MULLION_HALF_PHASE]`, pulling the structural `foundation` curb below `0 m` sea level (and even below the `-8 m` glazing deck) adjacent to deep coastal bays. Furthermore, `classifyBandedMaterial` and `oneill-kernel.wat` checked `edgeDist < LAND_SHOULDER_PHASE * 0.65` (`rock`) before `heightM <= SEA_LEVEL_M` (`water`), misclassifying submerged bays along the embankment as dry `rock` while `sampleCoarse` flagged `water: true`.
3. **Non-PoT coarse LOD wrapping & large-`ts`/`ts0` precision collapse:**
   Both `oneill-banded-v1.ts` and `oneill-habitat-v1.ts` only wrapped `ts` when `ctx.tilesAround0 % step === 0`, leaving coarse LOD levels `7..12` on non-PoT cylinders (such as `islandThree` `tilesAround0 = 320` with `step = 128..4096`) unwrapped and vulnerable to `Number.MAX_SAFE_INTEGER` float64 precision loss at large `ts`, and `heightAt`/`materialAt` multiplied `ts0 * TILE_BASE_M` directly before wrapping modulo circumference.
4. **Duplicated ground/overview boilerplate & non-finite guards:**
   Extracted shared `wrapBaseTileS0`, `wrapCylindricalMeters`, `resolveOverviewBand`, and finite-safe `buildCylinderGround` into `packages/worldgen/src/generators/wasm/runtime.ts`, eliminating duplication and preventing `NaN`/`Infinity` propagation in `generateOverview` and `sweepCapsule`.

## 2. Changes Made

- `packages/worldgen/src/generators/wasm/oneill-kernel.wat` + rebuilt `oneill-kernel.wasm` (`3,390 B <= 4,096 B`) + `bytes.ts`:
  - Added `rowWinSill` (`capSill`) into `$shShelf` on the land-shoulder blend path (`oneill-habitat-v1` sets `colShoulderT = -1`, leaving Option A bit-unchanged).
  - Moved `height <= 0.0 -> water` ahead of `edgeClass === 2 -> rock` so submerged land shoulders classify consistently as `water`, while preserving `edgeClass === 1 -> foundation` on window strips and the dry retaining-wall curb.
- `packages/worldgen/src/generators/wasm/runtime.ts`:
  - Added `wrapBaseTileS0`, `wrapCylindricalMeters`, `resolveOverviewBand`, and `buildCylinderGround`.
- `packages/worldgen/src/generators/oneill-banded-v1.ts`:
  - Unified `capSill` across window and land `shoulderShelf`, split shelf rise (`smoothstep(0, LAND_SHOULDER_PHASE, edgeDist)`) from interior terrain blend (`smoothstep(BAND_MULLION_HALF_PHASE, LAND_SHOULDER_PHASE, edgeDist)`) so `[0, BAND_MULLION_HALF_PHASE]` stays a dry seawall curb matching window mullions `C1`-smoothly across `uNorm in [-1, 1]`, reordered `heightM <= SEA_LEVEL_M` before embankment `rock`, and switched tile/scalar/overview/ground paths to shared overflow-safe helpers.
- `packages/worldgen/src/generators/oneill-habitat-v1.ts`:
  - Adopted shared `wrapBaseTileS0`, `wrapCylindricalMeters`, `resolveOverviewBand`, and `buildCylinderGround`.
- `packages/worldgen/src/generators/oneill-banded-v1.test.ts` & `packages/worldgen/src/generators/generators.test.ts`:
  - Added deterministic tests for `?ends=caps&bands=N` (`bands = 2, 4, 6, 8, 12`), end-cap seam continuity (`< 0.05 m`), dry seawall curb and coastline water consistency, non-PoT coarse LOD wrap (`level = 7..12`) + large `ts`/`ts0` precision, and `NaN`/`Infinity` guards.

## 3. Measurements & Verification

- `oneill-kernel.wasm` size: `3,390 B` (`<= 4,096 B` cap, `build.ts --check` PASS).
- `oneill-banded-v1` L0 tile (`measureBudget`): `0.33 ms` normalised (`1.00` factor, budget `4 ms`); WASM kernel `[oneill-wasm]` banded L0 `0.305 ms` vs TS `12.454 ms` (`40.8x` speedup).
- `oneill-habitat-v1` L0 tile (`measureBudget`): `0.32 ms` normalised (`1.00` factor, budget `4 ms`); WASM kernel `[oneill-wasm]` habitat L0 `0.281 ms` vs TS `11.924 ms` (`42.5x` speedup).
- Full checks (`biome check`, `tsc`, targeted `--repeats 25`, full `@arcward/worldgen` node vitest including goldens and WASM parity, `tools/check`, `@arcward/tool-check`, `@arcward/web` Vite build) executed cleanly after all edits.
