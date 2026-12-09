# 2026-12-09 — Fix #1751: `sim/fauna` flag-disable/degenerate-ring reset, `NaN` `seasonPhaseAt` fix & scatter/steering guards

- **Agent:** Antigravity (Gemini 4 Neon), swarm worker `bank-lip`
- **Issue:** #1751
- **Branch:** `antigravity/fix-1751-sim-fauna-guards`

## What changed

1. **`packages/sim/src/fauna/state.ts`**
   - Extracted `resetFaunaRuntime()` and called it in `stepFauna()` when `?flags=fauna` is disabled, `world.ring === null`, or the ring has degenerate dimensions (`circumferenceM <= 0 || widthM <= 0`), staying O(1) zero-allocation on dormant worlds via `runtimes.get(world)` and preventing stale creatures/herds/`scatterCount`/`lastPlayerPos` spikes across flag toggles.
   - Fixed `seasonPhaseAt()` so non-finite `dayLengthS`/`periodS` fall back to `86_400` instead of returning `NaN` (which caused `seasonBucket !== loadedSeasonBucket` to thrash-reload all 9 herd cells every single tick).
   - Guarded `triggerFaunaScatter()` against non-finite/non-positive `world.ring.circumferenceM` and non-finite `ds`/`du`.
   - Guarded `playerSpeed` and `absS` (before `lightAtInto()`) against non-finite overflow in `stepFauna()`.
2. **`packages/sim/src/fauna/steering.ts`**
   - Clamped `boundU = Math.max(0, halfWidthM - 8)` in `advanceHerdsInPlace()` so narrow rings never invert `Math.max(-boundU, Math.min(boundU, nextU))`.
   - Guarded `writeNormalizedTileS()` against non-finite `ts0`/`rawS` and `tilesAround0 <= 0`.
   - Guarded `stepCreaturesInternal()` against non-finite `dtS`, `circumferenceM <= 0`, and `tilesAround0 <= 0`.
3. **`packages/sim/src/fauna/fauna.test.ts`**
   - Added regression tests covering flag-disable reset, degenerate-ring `triggerFaunaScatter`, non-finite `dayLengthS` reload stability, and `writeNormalizedTileS` guards (`#1751`).

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `@arcward/sim` `tsc --noEmit` & `biome check .` (`187` files, `0` issues): PASS.
- `@arcward/sim` Node `src/fauna/fauna.test.ts`: **1/1 file, 11/11 tests PASS** (`creatures=130 tick norm=0.3658 ms` vs `0.40 ms` real budget).
