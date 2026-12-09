# 2026-12-09 — Fix #1714: `sim/gear` beacon normalization/ID guards, tick ring-reset/disable sync, and non-finite vital guards

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
**Issue:** #1714
**Branch:** `antigravity/fix-1714-sim-gear-guards`

## What changed
- **`packages/sim/src/gear/system.ts`**:
  - Bounded `isFiniteRingPos()` with `MAX_SAFE_RING_COORD = 1e15` (matching `sim/echo-stones` and `sim/artifacts`), validated `world.ring.circumferenceM > 0` and post-`normalisePos` finiteness BEFORE consuming `'shelter-beacon'` in `deployShelterBeacon()`, and sanitized `deployedAtTimeS`.
  - Added `allocateBeaconId()` and hardened `importGearSnapshot()` so imported beacon positions are verified after `normalisePos()`, `nextBeaconSeq` stays a safe integer `< Number.MAX_SAFE_INTEGER`, and new deployments never collide with imported `beacon-<n>` IDs.
  - Trimmed and validated non-empty string station IDs in `repairTransitRelayWithGear()` and `importGearSnapshot()`.
  - Updated `syncRingReset()` to return `boolean` so `gear.tick()` immediately calls `syncDerivedState(world, activeRt, true)` on ring switches (zero extra steady-state work) and keeps `rt.hudDetail.active`/`visible = false` + ring reset in sync when disabled.
  - Guarded `Number.isFinite(survival.air)` and `Number.isFinite(survival.warmth)` before restoring/caching `prevAir`/`prevWarmth`, and cleared `hasPrevAir`/`hasPrevWarmth`/`appliedPressurized` when `!survivalEnabled(world)`.
- **`packages/sim/src/gear/gear.test.ts`**:
  - Added regression test covering pre-consume beacon coordinate/ring validation, whitespace station IDs, `importGearSnapshot` overflow & `MAX_SAFE_INTEGER` beacon ID collision prevention, cross-ring `gearSystem.tick` state/HUD reset, `NaN` survival vital protection, and flag-disable HUD sync.

## Verification & measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS.
- `biome check packages/sim`: PASS (`187` files, `0` issues).
- `pnpm --filter @arcward/sim exec vitest run --project node src/gear/gear.test.ts`: **1/1 file, 7/7 tests PASS** (`201 ms`; `tick(active suit) normalised=0.00017 ms/call` vs `0.15 ms` budget).
