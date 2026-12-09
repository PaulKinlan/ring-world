# 2026-12-09 — Harden `worldgen/fauna` WASM tables, bounds, placement & catalog guards (#1872)

- **Agent:** `antigravity gemini-4-neon` (`@water-border`)
- **Issue:** `#1872`
- **Branch:** `antigravity/fix-1872-worldgen-fauna-guards`

## What changed

1. **`packages/worldgen/src/fauna/wasm/runtime.ts`**
   - Replaced string `lastRingKey` cache marker with `lastCtx: RingContext | null` and cleared `rt.lastCtx = null` *before* mutating shared linear-memory seed/CDF/style tables in `ensureRingTables()`. Eliminates both empty-string `ringKey === ''` initial-cache hits and cross-context aliasing when two `RingContext` instances share a `ringKey` or a mid-loop abort occurs.
   - Validated `ctx.provinceCdf.length >= styleCount`, finite positive `tilesAround0`/`invTilesAround0`/`halfWidthM`/`invHalfWidthM`, safe-integer positive i32 period bounds (`builderPeriodS`/`localPeriodS <= 0x1fff_ffff`, `provincePeriodS <= 0x7fff_ffff`), and finite `builderSeaOffset` ahead of WASM execution.
   - Hardened `fillFaunaWasmTriplet()` with `basePtIdx`/output-array bounds checks (`RangeError`) and component-wise `floorMod` fallback when `carry * TILE_BASE_M` or `nTs0 + carry` overflows float64 (`1e308`), keeping the normal finite fast path bit-identical.
   - Changed `runFaunaWasmBaseBatch()` to validate integer `nPts in [0, FAUNA_WASM_MAX_POINTS]`, verify `ensureRingTables(rt, ctx)`, wrap `evalFaunaBasePointsBatch()` in `try/catch`, and return `boolean` so callers fall back cleanly to scalar TS on unexpected traps.
2. **`packages/worldgen/src/fauna/place.ts`**
   - Added `isValidFaunaRingContext(ctx)` guard returning clean `emptyTile()` on degenerate ring dimensions (`tilesAround0`/`invTilesAround0`/`halfWidthM`/`invHalfWidthM <= 0` or non-finite, non-finite `waterLevelM`) and early-returning on empty `catalog.species`.
   - Added `default: return 0.3` fallback in `constructWeightForCondition()` so unknown runtime conditions do not poison `constructSum` and all land spawns with `NaN`.
   - Guarded non-finite `scratchClimate.{tempC,wetness}`, degenerate `ecology` dimensions and non-finite/negative `scratchEcology` entries, malformed species `{preferredTemp,preferredMoisture,seasonPeak,herdSize}`, and OOB pool indices (`idx < 0 || idx >= speciesCount` preventing stale `scratchWeights` tail reads from larger prior catalogs).
   - Fell back cleanly to scalar TS when `runFaunaWasmBaseBatch()` returns `false`.
3. **`packages/worldgen/src/fauna/catalog.ts`**
   - Guarded non-finite RGB channels in `groundAlbedo()`, non-finite/non-positive `biosphere.heightScale` and `sizeMinM`/`sizeMaxM`/`preferredTemp`/`preferredMoisture`, `default` branch in `proportionsForPlan()`, and empty `tree.lineages` fallback in `generateFaunaCatalog()`.
4. **Tests (`packages/worldgen/src/fauna/{fauna.test.ts,wasm/wasm.test.ts}`)**
   - Added deterministic regression tests covering shared/empty `ringKey` cross-context aliasing, invalid `RingContext` validation, `fillFaunaWasmTriplet` bounds & `1e308` overflow, `runFaunaWasmBaseBatch` bounds & simulated WASM trap fallback, degenerate `RingContext`, unknown condition, stale `scratchWeights` tail/OOB pool indices, malformed species/herdSize, and degenerate `EcologyGrid`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/worldgen typecheck`: PASS (`tsc --noEmit`).
- `pnpm --filter @arcward/worldgen exec biome check src/fauna`: PASS (`12` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/fauna/fauna.test.ts src/fauna/golden.test.ts src/fauna/wasm/wasm.test.ts`: **3/3 files, 12/12 tests PASS** (`golden.test.ts` bit-exact; `generateFaunaCatalog = 0.1582 ms` vs `1.0 ms` real budget; `placeFaunaCell = 0.1899 ms` vs `1.5 ms` real budget; `fauna-wasm placeFaunaCell WASM = 0.0769 ms` vs `TS = 0.0898 ms`).
