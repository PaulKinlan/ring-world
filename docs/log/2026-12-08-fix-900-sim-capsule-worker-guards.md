# Session Log — 2026-12-08 — fix-900-sim-capsule-worker-guards

- **Agent / Model:** `[antigravity hydrogen-l-tf-xhigh]`
- **Issue:** `#900` (`bug(sim): guard capsule/player/water non-positive circumference and non-finite ground/normal returns, and prevent post-stop timer re-arm in worker pump()`)
- **Branch:** `antigravity/fix-900-sim-capsule-worker-guards` (branched from `origin/main@e1cb8eb`)

## What was done
1. **Shared coordinate / circumference validation helpers (`packages/sim/src/player/capsule.ts`):**
   - Added `isValidCircumference(circumferenceM)` and `isFiniteRingPos(pos)` plus local `safeFinite` / `sanitiseRingPos` / `wrapOrSanitise` helpers.
   - Updated `localToRingPos`, `ringPosToLocal`, `createCapsuleState`, `resetCapsule`, `createFlatGround`, and `createHeightFieldGround` so non-positive / non-finite `circumferenceM` never causes `% 0` or `floorMod(..., 0)` `NaN` corruption in `@arcward/core` `deltaPosS` / `normalisePos` or `% tiles` `NaN` in `evalHeight`, and non-finite `heightFn` / `radiusM <= 0` inputs stay finite.
   - Updated `isWalkableNormal` to verify all three vector components are finite (`Number.isFinite`) so `[NaN, 0, 1]` cannot pass.
   - Updated `stepCapsule` to return early on invalid `circumferenceM` or non-finite capsule coordinates, sanitize non-finite `velS`/`velU`/`velH`, check `isFiniteRingPos` on `probe.pos` / `hit.pos` / `snap.pos` from `ground.sweepCapsule(...)`, and reject non-finite normal lengths (`!Number.isFinite(nLen)`).
2. **Player system (`packages/sim/src/player/system.ts`):**
   - Guarded `tick(world, dtS)` on `isValidCircumference(ring.circumferenceM)` and finite `dtS > 0`.
   - Guarded `posChangedExternally` with `isFiniteRingPos` and sanitized corrupted non-finite `view.pos` fields before `ground.heightAt` / `resetCapsule` (syncing `view.pos` and `view.prev` cleanly instead of seeding `NaN` when `rawFootH < groundH` evaluates `false`).
3. **Water controller (`packages/sim/src/water/controller.ts`):**
   - Guarded `waterStep` and `stepSwim` on `isValidCircumference(circumferenceM)` and `dtS > 0`.
   - Guarded `stepSwim`'s `ground.sweepCapsule(...)` return with `isFiniteRingPos(hit.pos)` and `!Number.isFinite(nLen) || nLen < 1e-9` before overwriting `capsule.local*`.
4. **Sim worker loop (`packages/sim/src/worker.ts`):**
   - Updated `pump()` to stop immediately (`if (run !== r || r.stopped) return;`) both between catch-up ticks in `step.ticks` and before arming `r.timer = setTimeout(pump, ...)`, preventing post-`stop()` ticks and leaked timers when `handle.stop()` runs synchronously during `tickOnce(r)`.
5. **Regression tests (verified failing before fix, passing after):**
   - `packages/sim/src/player/capsule.test.ts`
   - `packages/sim/src/player/system.test.ts`
   - `packages/sim/src/water/water.test.ts`
   - `packages/sim/src/worker.test.ts`

## Verification
- `pnpm --filter @arcward/sim test`: `21 passed | 1 skipped (22)` files, `182 passed | 1 skipped (183)` tests (`7.20s`, includes `chromium-isolated` `src/core/worker.browser.test.ts` `3/3`; `src/water/capture.test.ts` skipped on Node).
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm turbo run typecheck lint --force`: `50/50` tasks successful (`3.824s`).
