# 2026-12-09 — Fix #1732: `sim/survival` respawn hazard/alert reset, `NaN` wetness/vitals, disabled fall-pose reset & input guards

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
**Issue:** #1732
**Branch:** `antigravity/fix-1732-sim-survival-guards`

## What changed
- **`packages/sim/src/survival/model.ts`**:
  - Sanitized `state.wetness = clamp(state.wetness, 0, 1)` at the start of `stepSurvivalState()` so corrupted `NaN` wetness never poisons `ambientTempC` to `-200°C`.
  - Clamped `health`, `hydration`, `nutrition`, `warmth`, and `air` in `computeAlertLevel()` so any non-finite vital escalates safely to `'critical'` instead of silently evaluating `NaN <= threshold` as `false`.
- **`packages/sim/src/survival/system.ts`**:
  - Cleared all hazard flags (`dehydrated`, `hungry`, `chilled`, `hypoxia`, `overheated`, `incapacitated`, `fallImpact`), recomputed `state.alert`, and sanitized non-finite fallback `world.view.pos`/`yaw`/`pitch` in `respawnAtShelter()`.
  - Reset `wasGrounded = true`, `prevVelH = 0`, `hasPrevPose = false`, and ran `syncRingState(rt, world)` on disabled ticks so re-enabling survival after a drop or ring switch cannot trigger bogus fall-impact damage.
  - Added `syncRingState()`, `isFinitePos()` guard before `activeWater().waterAt()`, finite vital recovery, and hazard/`alert` recomputation in `drinkFreshwater()`, `consumeNativeFood()`, and `restAtShelter()`.
  - Guarded `Number.isFinite(dtS) && dtS > 0` before dividing in `posVel` and `Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0` before calling `lightAtInto()`.
- **`packages/sim/src/survival/survival.test.ts`**:
  - Added regression tests covering all four groups (`#1732`).

## Verification & measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS.
- `biome check packages/sim`: PASS (`187` files, `0` issues).
- `pnpm --filter @arcward/sim exec vitest run --project node src/survival/survival.test.ts`: **1/1 file, 7/7 tests PASS** (`134 ms`; `tick normalised=0.00092 ms/call` vs `0.2 ms` budget).
