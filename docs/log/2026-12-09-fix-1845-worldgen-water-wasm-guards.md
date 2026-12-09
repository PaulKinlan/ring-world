# 2026-12-09 — fix-1845-worldgen-water-wasm-guards

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** `#1845` (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-1845-worldgen-water-wasm-guards`

## Summary of Changes
1. **`packages/worldgen/src/water/wasm/runtime.ts`**
   - Validated integer `nx`/`ny` in `[1, MAX_GRID_DIM]`, finite `originS`/`originU`, finite positive `cellM`, integer `octaves` in `[0, TERRAIN_OCTAVES]`, valid `RingContext` dimensions, and `mask`/`outBaseH` lengths `>= nx * ny`.
   - Added overflow-safe `floorMod(originS, circumference)` fallback only when `!Number.isFinite(originS + nx * cellM)`, keeping normal coordinates 100% bit-exact.
2. **`packages/worldgen/src/water/carve/wasm/index.ts`**
   - Guarded `ensureBucketItemsCapacity()` against non-integer, negative, and `> 1 GiB` (`0x4000_0000`) byte capacities ahead of `mem.grow()`.
3. **`packages/worldgen/src/water/fine/wasm/index.ts`**
   - Updated `align8()` to `Math.ceil(n / 8) * 8` (avoiding 32-bit int32 wrap) and made `ensureBytes()` return `boolean` with a `0x4000_0000` byte cap + `try/catch` around `mem.grow(pages)`.
   - Validated safe-integer dimensions and TypedArray lengths across `applySubNoiseAndSeaWasm`, `floodSubLatticeWasm`, `propagateLevelsAndFlowWasm`, and `buildCarveBucketsAndLakeNearWasm` so invalid/OOM calls fall back cleanly to TS.
4. **`packages/worldgen/src/water/network/wasm/index.ts`**
   - Updated `align8()` and `ensureBytes()` (`0x4000_0000` cap + `try/catch` around `mem.grow()`).
   - Validated dimensions, array lengths, `evap`/`cellArea`, `wet` cell indices, and basin slice bounds across `terminalLakesWasm`, `keepFourConnectedWasm`, and `createLakeOutlineScratch`.
5. **Tests:** Added regression coverage across all 4 `wasm.test.ts` suites.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/worldgen typecheck`: PASS
- `pnpm --filter @arcward/worldgen lint`: PASS (`269` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/water/wasm.test.ts src/water/carve/wasm/wasm.test.ts src/water/fine/wasm/wasm.test.ts src/water/network/wasm/wasm.test.ts`: **4/4 files, 17/17 tests PASS** (`1.09 s`; `buildTree tuned=3.64 ms`, `prepareProvince=0.386 ms`, `water/fine=0.1798 ms/cell`, `neighboursOf=0.109 ms`, `finishLakes=0.377 ms`)
