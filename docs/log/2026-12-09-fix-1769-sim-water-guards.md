# 2026-12-09 — Fix sim/water degenerate RingSpec, non-finite pos/capsule coords, ring-switch swim reset & dormant alloc (#1769)

**Tool / model:** Antigravity (`gemini-4-neon`), worker `@water-border`
**Issue:** #1769
**Branch:** `antigravity/fix-1769-sim-water-guards`

## What changed
- `packages/sim/src/water/state.ts`:
  - Tightened `isFullRingSpec()` in `defaultWaterForRing()` to require finite positive `circumferenceM` and `widthM`, returning `null` instead of throwing inside `ringContext()`.
  - Tracked `lastRing` on `WaterRuntime` and added `resetWaterIfPresent()` (zero-alloc on dormant/disabled worlds via `runtimes.get(world)`) and `syncWaterStateForRing()` (resets stale `mode`/`feetDepthM` on ring switches).
- `packages/sim/src/water/system.ts`:
  - Routed disabled/null-ring/invalid-circumference/path/non-walk ticks through `resetWaterIfPresent(world)` instead of eagerly allocating a runtime.
  - Guarded `isFiniteRingPos(world.view.pos)` ahead of `water.waterAt()` and called `syncWaterStateForRing(world, world.ring)` so ring transitions clear stale `'swim'` hysteresis even when `water/system.ts` runs standalone.
- `packages/sim/src/water/controller.ts`:
  - Added `isFiniteCapsulePos()` guard in `waterStep()` (preventing `state.feetDepthM = NaN`) and `stepSwim()` (preventing `buoyant = NaN` / `capsule.velH = NaN`).
  - Guarded finiteness of `scratchLocal` after `ringPosToLocal()` inside `stepSwim()`.
- `packages/sim/src/water/water.test.ts`:
  - Added regression coverage for degenerate full `RingSpec`, ring-switch swim hysteresis reset, non-finite `view.pos` skipping `waterAt()`, and non-finite capsule coordinates in `waterStep()`/`stepSwim()`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/sim typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/sim lint`: PASS (`biome check .`, `187` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run src/water/water.test.ts`: PASS (`24/24` tests, `598 ms`)
