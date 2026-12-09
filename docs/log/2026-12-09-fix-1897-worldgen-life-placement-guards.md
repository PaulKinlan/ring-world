# 2026-12-09 — `worldgen/life/placement` degenerate-ring, cover/clump & WASM bounds guards (#1897)

**Agent:** Antigravity (Gemini 4 Neon)  
**Branch:** `antigravity/fix-1897-worldgen-life-placement-guards`  
**Issue:** #1897

## Root cause

1. **`packages/worldgen/src/life/placement/density.ts`:**
   - `evalCoverCached()` / `evalClumpCached()` returned `NaN` on non-finite `xIn`/`yIn`/`pxIn` or `pxIn < 0`, and `pxIn = NaN` thrashed the per-octave cache every call.
   - `normaliseTS()`, `plantCover()`, and `speciesDensity()` emitted `NaN` on degenerate `RingContext` (`circumferenceM <= 0`, `tilesAround0 <= 0`, `halfWidthM <= 0`, or non-finite inverses).
2. **`packages/worldgen/src/life/placement/place.ts`:**
   - `placePlants()` threw `TypeError` instead of `RangeError` on null/non-object `key`, computed `wrappedTs = NaN` on degenerate `circumferenceM <= 0`, and ran unnecessary scratch setup when `cyStart >= cyEnd`.
3. **`packages/worldgen/src/life/placement/wasm/runtime.ts`:**
   - Exposed raw unguarded WASM exports: `scanSpeciesPass1()` with `activeCount > 16` read OOB past `PASS1_SITES_OFFSET_BYTES` into `PASS1_SURV_OFFSET_BYTES` (proven in TDD: returned 437 bogus survivors!), `cyStart < 0` or `cyEnd > 64` risked OOB writes, non-finite args or non-positive periods trapped WASM `i32.trunc_f64_s`, and `ensureRingSeeds`/`ensureCoverSeed`/`ensureClumpSeed` thrashed on `NaN` period values.

## Fix

- Added non-finite and degenerate-ring guards in `evalCoverCached()`, `evalClumpCached()`, `normaliseTS()`, `plantCover()`, and `speciesDensity()` in `density.ts`.
- Validated non-null `key` (`RangeError`), degenerate `RingContext`, and empty `[cyStart, cyEnd)` overlap in `place.ts`.
- Wrapped `scanSpeciesPass1()`, `evalCenter()`, `evalDxPair()`, and `evalDyPair()` with bounds/finiteness checks and `try/catch` guards in `wasm/runtime.ts`, and sanitized period values in `ensureRingSeeds()`/`ensureCoverSeed()`/`ensureClumpSeed()`.
- Added TDD regression tests in `density.test.ts`, `place.test.ts`, and `wasm/placement-wasm.test.ts` (all 3 failed before patch, passed after).

## Verification

- `vitest run src/life/placement/density.test.ts src/life/placement/place.test.ts src/life/placement/golden.test.ts src/life/placement/wasm/placement-wasm.test.ts`: **4/4 files, 23/23 tests PASS** (`3.37 s`, byte-identical WASM/TS parity + `golden.test.ts` PASS).
- `node tools/check/src/cli.ts`, `@arcward/worldgen` `tsc --noEmit`, and `biome check` on all 6 modified files.
