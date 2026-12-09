# 2026-12-08: Guard `packages/sim/src/craft` against non-finite sweep hits/normals, velocity overflow, and corrupted view/dt (#946)

**Tool / model:** `[antigravity hydrogen-l-tf-xhigh]`  
**Issue:** `#946`  
**Branch:** `antigravity/fix-946-sim-craft-guards`

## What Was Fixed
1. **`packages/sim/src/craft/step.ts`:**
   - Added exported `isFinitePos` / `sanitisePos` helpers shared across `step.ts`, `system.ts`, and `state.ts`, and sanitized inputs inside `sampleCraftSupport` before `ground.heightAt` / `water.waterAt`.
   - Updated `enforceEnvelopes` to use `Math.hypot(velS, velU, velH)` (preventing `vel * vel` overflow) and reset non-finite velocities to `0` even when `maxSpeedMps === 0` (`'flycycle'` / `'suit'`).
   - Guarded Tier 1 `'suit'` `ground.sweepCapsule` `hit.pos` (falling back to finite pre-sweep target if non-finite) and checked `Number.isFinite(nLen)` before dividing `hit.hitNormal / nLen`.
2. **`packages/sim/src/craft/system.ts`:**
   - Updated `posChangedExternally` to treat non-finite `view.prev` / `lastEye` / `circumferenceM` as a discontinuity instead of silently returning `false` on `NaN`.
   - Added `safeGroundHeight` so `ground.heightAt` is never called with non-finite `view.prev` coords, and sanitized `state.pos` / `state.vel*` across both Tier 1 `'suit'` telemetry mirroring and mounted craft syncs (preventing `NaN` propagation when `dtS <= 0` or `NaN`).
3. **`packages/sim/src/craft/state.ts`:**
   - Sanitized `rt.state.pos` before `wrapPos` / `sampleCraftSupport` / `world.view.pos` sync in `mountCraft` and `dismountCraft`.
4. **Tests (`step.test.ts`, `system.test.ts`):**
   - Added failing-first unit tests for non-finite `sweepCapsule` `hit.pos`, overflowed `hitNormal`, `1e200` `ship` velocity clamping, and non-finite `view.prev`/`view.pos` with `dtS = 0`.

## Verification
- `pnpm biome check packages/sim/src/craft/`: `10` files checked, `0` errors.
- `pnpm --filter @arcward/sim exec vitest run --project node`: `21 passed | 1 skipped (22)` files, `186 passed | 1 skipped (187)` tests (`2.73 s`; `water/capture.test.ts` skipped on Node).
- `pnpm --filter @arcward/sim exec vitest run --project chromium-isolated`: `1 passed (1)` file (`src/core/worker.browser.test.ts`), `3 passed (3)` tests (`4.38 s`).
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm turbo run typecheck lint --force`: `50/50` tasks successful (`5.086 s`).
