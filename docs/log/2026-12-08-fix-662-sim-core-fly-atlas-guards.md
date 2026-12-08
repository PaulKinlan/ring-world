# Fix #662: Harden sim core, fly, and atlas bounds & non-finite guards

- **Date:** 2026-12-08
- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `waterfalls`
- **Issue:** #662 (`bug(sim): wrapPos ts0 normalization, TickLoop/look/fly/path non-finite guards, and atlas waypoint dedup & snap guards`)
- **Branch:** `antigravity/fix-662-sim-core-fly-atlas-guards`

## What changed

Strictly inside `packages/sim/src/{core,fly,atlas}/**`:

1. **`packages/sim/src/core/pos.ts`**
   - Tightened `wrapPos` fast-path to verify `Number.isInteger(pos.ts0) && pos.ts0 >= 0 && pos.ts0 < circumferenceM / TILE_BASE_M` so out-of-range or fractional `ts0` values with `0 <= s < 64` are properly normalised; added finite / `circumferenceM > 0` guards.
2. **`packages/sim/src/core/loop.ts`**
   - Guarded `TickLoop` constructor (`tickHz` finite & `> 0`) and `TickLoop.advance(nowMs)` so non-finite timestamps return `{ ticks: 0, droppedMs: 0 }` without permanently poisoning `#lastMs` / `#accMs`.
3. **`packages/sim/src/core/{look,sim,world,path}.ts`**
   - `look.ts`: guarded `wrapAngle`, `clampPitch`, and `applyLook` against non-finite inputs.
   - `sim.ts`: guarded `consumed.{x,y}` priming and look-delta computation in `stepWorld` against non-finite `input.lookAccumX`/`Y` so a corrupt snapshot cannot poison `view.{yaw,pitch}` or `consumed`.
   - `world.ts`: guarded `teleport` and `setRing` against non-finite `pos`, `look`, and `altM`.
   - `path.ts`: filtered out non-finite keyframes in `startPath` (emitting `pathDone` immediately if none remain so user input is never locked out), guarded non-positive/non-finite `dtS` in `stepPath`, and clamped interpolated pitch with `clampPitch`.
4. **`packages/sim/src/fly/fly.ts`**
   - Guarded `flySpeed` (`speedLog10` finite & clamped) and `flyStep` (`dtS > 0`, `circumferenceM > 0`, finite `view.{yaw,pitch}`, `moveX`/`moveY`, `len`, and step deltas).
5. **`packages/sim/src/atlas/{atlas,snap,state}.ts`**
   - `atlas.ts`: validated `Number.isSafeInteger(i) && Number.isSafeInteger(j)` in `visitSector`; normalised non-finite `atMs` to `0` in `recordDiscovery`; deduplicated waypoints by `id` (latest wins), guarded non-array `entries`/`waypoints`, and clamped `sectorsVisited` to `Number.MAX_SAFE_INTEGER` in `loadSnapshot`.
   - `snap.ts`: guarded `snapFeatureOnRay` against non-finite/infinite `dir`, negative/non-finite `snapRad`, non-finite `origin`/`C`, non-finite candidate `score`/`pos`/`dist`/`sizeM`, and changed `cosAngle < cosLimit` to `!(cosAngle >= cosLimit)` so `NaN` never passes the cone test.
   - `state.ts`: guarded `collectSurveyCandidates`, `attachSurveyFeature`, `stepAtlas`, and `handleLoadAtlas` against non-finite positions/angles so `stepAtlas` never thrashes its cell cache (`NaN !== NaN`) or calls `featuresNear`/`visitSector` with `NaN`.
6. **Regression tests**
   - Added unit tests in `core/{pos,loop,sim,path}.test.ts`, `fly/fly.test.ts`, and `atlas/atlas.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/sim typecheck`: PASS
- `pnpm --filter @arcward/sim lint`: PASS (`55` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run --project node`: **16/16** files (1 skipped), **135/135** tests PASS (`2.28 s`; `sim tick (clock + fly): 0.56 us`, `sim-atlas tick p95: 0.0381 ms`)
