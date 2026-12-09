# 2026-12-09 — Fix #1726: `sim/building` infinite-loop ID guard, degenerate RingSpec/tick guards & getter ring-sync

- **Agent:** Antigravity (Gemini 4 Neon), swarm worker `bank-lip`
- **Issue:** #1726
- **Branch:** `antigravity/fix-1726-sim-building-guards`

## What changed

1. **`packages/sim/src/building/log.ts`**
   - Added `isValidPartId()` (`Number.isSafeInteger(id) && id >= 1 && id < Number.MAX_SAFE_INTEGER`).
   - Fixed the infinite loop in `RingBuildingLog.importSnapshot()` when duplicate unsafe integer IDs (`1e20`, `Number.MAX_SAFE_INTEGER`) were present (`Math.max(id, maxId) + 1 === id`); allocates unique safe IDs with bounded fallback, rejects non-finite/non-positive `circumferenceM` before clearing `this.parts`, checks `isPosFinite(pos)` post-`normalisePos()`, scans past corrupt leading entries up to `this.maxParts` valid records, and bounds `this.nextId`.
   - Guarded `RingBuildingLog.place()` against non-finite/non-positive `ring.circumferenceM` and `ring.widthM`, non-finite `snapped` / `reachM`, exhausted `this.nextId >= Number.MAX_SAFE_INTEGER`, and non-finite `currentTick`.
   - Sanitized `currentTick` and `p.createdTick` in `syncToBuffer()` so `buf.patina[i]` can never become `NaN`.
   - Guarded `evaluateEnclosedShelterInto()` against non-finite/non-positive `circumferenceM` and non-finite `ds`/`du`/`dh` so `NaN > rMaxSq === false` can never falsely mark parts enclosed.
2. **`packages/sim/src/building/system.ts`**
   - Invoked `syncRing(world, rt)` in `getBuildingLog(world)` and `getBuildingInstanceBuffer(world)` so getters never expose stale parts across ring changes prior to the next tick.
   - Updated `system.tick()` patina sync check to guard `Number.isFinite(world.tick)` and refresh immediately on `world.tick < activeRt.lastPatinaSyncTick` rewinds.
3. **`packages/sim/src/building/building.test.ts`**
   - Added regression tests covering all paths (`#1726`).

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `@arcward/sim` `tsc --noEmit` & `biome check .` (`187` files, `0` issues): PASS.
- `@arcward/sim` Node `src/building/building.test.ts`: **1/1 file, 6/6 tests PASS** (`tick(64 parts) normalised=0.00003 ms/call` vs `0.20 ms` budget).
