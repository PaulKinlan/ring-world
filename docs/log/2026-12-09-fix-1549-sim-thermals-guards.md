# 2026-12-09 — Guard cross-ring & flag-disable glider state, extreme-velocity overflow, and deep-water splashdown reason in `sim/thermals` (`Closes #1549`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-craft`)
- **Issue:** Closes `#1549` (100% file-disjoint from `field.ts`/`wasm/` in PR `#1485`)

## What changed
- **`packages/sim/src/thermals/state.ts`:**
  - Guarded `getThermalState(world)` and `getGliderState(world)` with `world.ring !== null && rt?.hasSample && rt.lastRing === world.ring` so ring swaps or ring clears never expose stale thermal samples or active glider state from the previous ring.
- **`packages/sim/src/thermals/system.ts`:**
  - Cleaned up active glider & cached sample/column state (`endGlide(..., 'yield')`, `hasSample = false`, `hasColumns = false`, `columns.length = 0`, `lastDominantSource = 'none'`, `lastRing = world.ring`) via `peekThermalRuntime(world)` when `?flags=ring-thermals` is disabled or `world.ring` is cleared (zero allocations when dormant).
  - Reset `rt.lastDominantSource = 'none'` on `ringChanged` so spawning on a new ring inside the same thermal source kind re-emits `thermals.source.enter`.
  - Added `touchedDeepWater(pos, water)` so descending glider splashdowns onto deep water (`depthM > SWIM_DEPTH_M`) emit `thermals.glide.end` with `{ reason: 'water' }` instead of `'touchdown'`.
  - Clamped player horizontal/vertical launch velocity before `Math.hypot` during airborne glider deployment to prevent `Infinity`/`NaN` launch states.
- **`packages/sim/src/thermals/glide.ts`:**
  - Clamped `state.velS/U/H` against `MAX_GLIDER_VEL_MPS = 1e6` and guarded `Number.isFinite(rotScratch.aH)` / `Number.isFinite(rotScratch.aS)` and `airspeedMps` so extreme velocities (e.g. `1e200`) never overflow `rotatingFrameAccel` into `Infinity`/`NaN`.
- **`packages/sim/src/thermals/thermals.test.ts`:**
  - Added deterministic regression test covering cross-ring `null` isolation + `thermals.source.enter` reset, mid-glide flag-disable teardown, deep-sea `reason: 'water'` splashdown, and `1e200` extreme-velocity finiteness.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `@arcward/sim` `tsc --noEmit` & `biome check .` (`167` files, `0` issues): PASS
- `@arcward/sim` Node Vitest (`src/thermals/thermals.test.ts`): **1/1 file, 12/12 tests PASS** (`3.34 us/tick` normalised vs `50 us` real budget)
