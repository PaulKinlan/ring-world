# 2026-12-08 — Fix sim water survey wrap across s=0, stale WaterState across teleport/setRing, and non-finite guards (#581)

**Tool / model:** Antigravity (`gemini-4-neon`)  
**Issue:** #581  
**Branch:** `antigravity/fix-581-sim-wrap-water-guards`

## What was broken

1. **`firstWaterOnRay` discarded `normalisePos(p, C)` (`packages/sim/src/survey/survey.ts:192`):** `normalisePos` returns a new `RingPos` instead of mutating `p` in place, so whenever a survey ray marched out of the starting 64 m tile (especially anti-spinward across `s = 0`), `water.waterAt(p.ts0, p.s, p.u)` received out-of-range `s` and `surveyViewWithHit` returned an unnormalised `hitPos`.
2. **`intersectRingArch` returned `NaN` `ArchHit` for non-finite `pos` (`packages/sim/src/survey/arch.ts:68, 95-101`):** `Math.abs(NaN) > halfW` and `rawSNorm >= 1` are both `false`, allowing `NaN` `uM`/`sNorm` through to `sectorCoordsAt` / `encodeSector`.
3. **Stale `WaterState.mode` across `setRing`/`teleport`/`placePlayer` and unguarded non-finite water samples (`packages/sim/src/water/system.ts`, `packages/sim/src/player/system.ts`):**
   - `water/system.ts` kept the prior `state.mode` when sampling a new location, and `player/system.ts` reset the capsule on `ringChanged || modeEntered || teleported` without clearing stale `mode === 'swim'`, trapping a teleported swimmer in `'swim'` at wading depth (`1.25..1.4 m`) or un-grounding them on shallow water; `placePlayer` also left stale `WaterState` until the next tick.
   - `water/system.ts` did not verify `Number.isFinite(sample.depthM) && Number.isFinite(sample.surfaceM)` (unlike `place.ts:76`).
4. **Non-finite `dtS`, movement input, `groundH`, and `maxSearchRadiusM` (`clock/clock.ts`, `player/system.ts`, `player/capsule.ts`, `player/place.ts`):**
   - `advanceClock(clock, dtS)` lacked `!Number.isFinite(dtS) || dtS <= 0` guard.
   - Non-finite `moveX`/`moveY`/`yaw` or `moveS`/`moveU` permanently poisoned `capsule` and `view.pos` to `NaN`, and `groundH = +Infinity` lifted the player to `+Infinity`.
   - `resolvePlacement` with `maxSearchRadiusM = Infinity` ran ~1,014 doubling rounds and pushed `Infinity` into `radii`.

## What changed

- `packages/sim/src/survey/survey.ts`: replaced discarded `normalisePos(p, C)` with in-place zero-alloc `wrapPos(p, C)` in `firstWaterOnRay`, and guarded `Number.isFinite(w.depthM) && Number.isFinite(w.surfaceM)` in `surfaceWater`.
- `packages/sim/src/survey/arch.ts`: rejected non-finite `pos` coordinates up front in `intersectRingArch` and verified finite `uM`/`sNorm` in `tryRoot`.
- `packages/sim/src/water/system.ts`: required finite `sample.depthM > 0` and finite `sample.surfaceM`.
- `packages/sim/src/player/system.ts`: cleared `WaterState` in `placePlayer()`, cleared stale `mode === 'swim'` on `ringChanged || modeEntered || teleported`, and guarded non-finite `groundH`, `moveX`, `moveY`, and `view.yaw`.
- `packages/sim/src/player/capsule.ts`: sanitised non-finite `moveS`/`moveU` to `0` in `stepCapsule`.
- `packages/sim/src/clock/clock.ts`: added `if (!Number.isFinite(dtS) || dtS <= 0) return;` to `advanceClock`.
- `packages/sim/src/player/place.ts`: defaulted non-finite `maxSearchRadiusM` / `waterLevelM` safely and clamped negative `maxSearchRadiusM` to `0`.
- Added targeted regression tests in `survey.test.ts`, `water.test.ts`, `system.test.ts`, `clock.test.ts`, and `place.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `@arcward/sim` `typecheck` & `lint` (50 files): 0 errors, 0 warnings.
- `@arcward/sim` Node unit tests: 15/15 files, 116/116 tests passed (`2.15 s`).
- `TURBO_SCM_BASE=origin/main pnpm check`: passed all affected tasks (`@arcward/sim` + `@arcward/web` Node + Chromium).
