# 2026-12-09 — `fix(sim/weather-terminator)` cross-ring getter isolation, invalid-ring cleanup, `lastPhase` reset & signed `surfaceH` (`#1564`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@water-border`)
- **Issue:** `#1564` (`found,bug,size-S`)
- **Branch:** `antigravity/fix-1564-sim-weather-terminator-guards`

## What changed

Strictly inside `packages/sim/src/weather-terminator/`:

1. **`packages/sim/src/weather-terminator/state.ts`**:
   - **Cross-ring getter isolation:** `getTerminatorWeatherState(world)` now verifies `rt.lastRing === world.ring`, preventing callers from reading the previous ring's stale microclimate sample between `setRing()` and the next tick.
   - **Invalid-geometry ring cleanup:** Extracted `clearRuntimeState(rt)` and invoked it both when `!world.ring` and when ring dimensions are invalid (`!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0 || !Number.isFinite(radiusM) || radiusM <= 0`) so stale prior-ring state is never retained.
   - **Ring-switch & non-finite-pose `lastPhase` reset:** Resets `rt.hasSample = false` and `rt.lastPhase = 'none'` on `ringChanged`, and syncs `rt.lastPhase = 'none'` (emitting the transition event) when `!isFiniteRingPos(pos)` resets the sample to `'none'`.
   - **Signed below-datum `surfaceH`:** Removes the `Math.max(0, groundH)` clamp when caching `rt.surfaceH` from worldgen ground so `aglM = Math.max(0, sampleH - rt.surfaceH)` remains accurate inside below-datum valleys and basins.
2. **`packages/sim/src/weather-terminator/weather-terminator.test.ts`**:
   - Added regression test covering cross-ring `getTerminatorWeatherState` isolation on `setRing(w, specB)`, recovery on `specB` dawn, non-finite pose reset & recovery, and invalid-geometry ring clearing.

## Checks

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `pnpm --filter @arcward/sim typecheck` & `lint`: **PASS** (`171` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run src/weather-terminator/weather-terminator.test.ts`: **PASS** (`1/1` file, `5/5` tests; `evaluateTerminatorMicroclimateInto = 3.17 us/call`, `idle = 0.030 us/tick`, `active = 2.52 us/tick`)
