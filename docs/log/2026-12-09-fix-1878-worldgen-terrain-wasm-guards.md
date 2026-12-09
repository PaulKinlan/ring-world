# 2026-12-09 — `worldgen/terrain` WASM ring-table aliasing, buffer/octave/coord bounds & trap guards (#1878)

**Agent:** Antigravity (Gemini 4 Neon)  
**Branch:** `antigravity/fix-1878-worldgen-terrain-wasm-guards`  
**Issue:** #1878

## Root cause

1. **`packages/worldgen/src/terrain/wasm/runtime.ts`:**
   - `lastRingKey` initialized to `''`, so a `RingContext` with `ringKey === ''` skipped table population on the first call.
   - `ensureRingTables()` mutated `rt.octH0*`/`rt.provCdf`/`rt.style*` before checking each `styles[i]`, leaving the prior ring's cache key pointing at half-overwritten linear-memory tables after a mid-loop abort (proven in TDD: 31 m silent height corruption on subsequent calls for the original ring).
   - `fillTileBaseHeightsWasm()` did not validate `colTs0`/`colS` lengths (`>= TILE_HEIGHT_SAMPLES`), integer `octaveEnd in [0, TERRAIN_OCTAVES]`, finite `baseTuVert`/`step`/column coords, or isolate WASM traps.
   - `classifyTileMaterialsWasm()` called `.set(heights)`/`.set(waterSurface)`/`outMaterial.set(rt.matOut)` without length bounds (throwing `RangeError` on oversized/undersized buffers), did not validate finite positive `step` or finite `baseTuVert`/`waterLevelM`/`foundationBandM`/`invHalfWidthM`, and did not isolate WASM traps.
2. **`packages/worldgen/src/terrain/wasm/scalar-runtime.ts`:**
   - `ensureRingTables()` did not clear `rt.lastCtx = null` before mutating shared tables (proven in TDD: 17 m silent height corruption on subsequent calls for the original ring after a mid-loop abort), and did not validate `provinceCdf.length >= styleCount` or positive integer periods / finite params.
   - `evalBaseHeightScalarWasm()` did not isolate WASM traps in `try/catch`.

## Fix

- Switched `runtime.ts` table caching to `lastCtx: RingContext | null`, cleared `rt.lastCtx = null` ahead of table writes in both `runtime.ts` and `scalar-runtime.ts`, and validated `provinceCdf.length >= styleCount`, positive integer periods, and finite ring parameters.
- Hardened `fillTileBaseHeightsWasm()`, `classifyTileMaterialsWasm()` (with `.subarray(0, N)` for larger scratch buffers), and `evalBaseHeightScalarWasm()` with bounds checks and `try/catch` trap fallback.
- Added TDD regression tests in `packages/worldgen/src/terrain/{wasm.test.ts,wasm-scalar.test.ts}` (confirmed reproducing silent height corruption before fix, passing after).

## Verification

- `vitest run src/terrain/wasm.test.ts src/terrain/wasm-scalar.test.ts src/terrain/golden.test.ts`: **3/3 files, 9/9 tests PASS** (`golden.test.ts` 20 tiles × 5 presets bit-exact; `heightAt = 2.264 us` vs `5 us` budget; `generateTile L0` `4.79x–16.62x` WASM speedup).
- `node tools/check/src/cli.ts`, `@arcward/worldgen` `tsc --noEmit`, and `biome check` on all 4 modified files.
