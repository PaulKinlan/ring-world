# 2026-12-11 — `sim-hull-walk`: Underside walking, magnetic boots, free-drift path & tether return (#4952)

- **Tool / model:** `[antigravity render-taa]`
- **Issue:** Closes `#4952` (`docs/tasks/sim-hull-walk.md`, `docs/design/60-the-hull-walk.md`)
- **Branch:** `antigravity/feat-4952-sim-hull-walk`
- **Flag:** `?flags=hull-walk` (`HULL_WALK_FLAG = 'hull-walk'`)
- **Parallel staging:** Built against a temporary local mirror (`packages/sim/src/hull-walk/hull-surface-mirror.ts`) matching `#4951` (`PR #5149` `worldgen-hull`); kept Draft until `#4951` merges onto `main` and the mirror types are swapped to direct `@arcward/worldgen` imports.

## What was built

1. **Exact rotating-frame outer-hull physics (`packages/sim/src/hull-walk/physics.ts`):**
   - Uses `@arcward/core` `rotatingFrameAcceleration` (`outwardSpinGravityMps2`) so apparent outward spin gravity `(omega * r + vS)^2 / r` at radius `r = R - h > R` agrees across open rings (`small`..`great`), closed O'Neill cylinders (`islandThree`), and zero-spin rings (`isZeroSpinRing`).
   - Exact closed-form analytic free-drift evaluator (`evaluateFreeDriftAt` / zero-allocation `evaluateFreeDriftInto` / `sampleFreeDriftPath`) projecting a force-free inertial straight line `(X(t), Y(t), U(t))` back into the rotating ring frame using cancellation-free conjugate radial separation (`deltaR = (2 * r0 * dX + dX^2 + Y^2) / (r + r0)`), Horner `phi - sin(phi)` small-angle rotation for `|omega * t| < 0.25`, and exact angular-momentum-conserving `vS(t) = (r0 * vS0 - omega * (r + r0) * deltaR) / r`.
   - Sub-millimetre (`< 1e-3 m`) parity against independent 2,400-step RK4 integration of the exact cylindrical rotating-frame ODE from `R = 3,200 m` (`islandThree`) through `R = 1.496e11 m` (`great` ring).
2. **Magnetic boot hold limits (`packages/sim/src/hull-walk/boots.ts`):**
   - `evaluateBootHold` / zero-alloc `evaluateBootHoldInto`, `effectiveBootHoldSpeedMps`, `effectiveBootMaxGravityG`.
   - Slow walking (`2.4 m/s`) holds cleanly on every walkable metallic hull surface (`plate`, `rib`, `patch`, `scar`, `radiator`, `rim-root`, `spill-pipe`, `hatch`) under standard `1 g` spin.
   - Typed release reasons: `'jump'` (`INPUT_BUTTONS.jump` with `-1.6 m/s` outward push-off), `'speed'` (`INPUT_BUTTONS.run` exceeding grip-scaled speed limit), `'gap'` (`|dh| > 1.8 m` step drop, non-finite height, `material === 'window-frame'`, or `grip < 0.15`), `'overload'` (`outwardGravityG > effectiveMaxGravityG`), and `'manual'`.
3. **Hull-walk controller, events & automatic tether return (`packages/sim/src/hull-walk/controller.ts`, `types.ts`, `public.ts`):**
   - `WeakMap<World, HullWalkRuntime>` state (keeps `World` untouched and `systems-lazy.ts` untouched — `+0 B` cold-boot Sim Worker impact, `0.000 ms` / `0` allocs when `?flags=hull-walk` is off).
   - Lifecycle API: `enterHullWalk`, `exitHullWalk`, `releaseHullBoots`, `triggerTetherReturn`, `setHullSurfaceSampler`, `setHullHatchesProvider`, `setHullBootConfig`, `setHullWalkComfort`, `getHullWalkState`, `isHullWalkActive`, `stepHullWalk`, `hullWalkSystem` (`order: 245`).
   - Typed events (`HullReleasedEvent`, `HullTetherReturnEvent` `'engaged'` & `'arrived'`) delivered via `onHullWalkEvent` / `drainHullWalkEvents` and logged via `obs.event(...)`.
   - Automatic tether catches drifting players by distance (`120 m`, or `32 m` with `reducedMotion: true`) or duration (`8.0 s`, or `2.5 s` with `reducedMotion: true`), smoothly reels them back across any `s = 0` wrap seam via `smootherstep` outside the hull shell to `lastHatch.pos`, and updates `lastHatch` when walking past closer hatches.

## Verification & Measurements

- **Unit tests (`packages/sim/src/hull-walk/hull-walk.test.ts`):**
  - `pnpm --filter @arcward/sim exec vitest run --project node --repeats 4 src/hull-walk/hull-walk.test.ts src/core/systems-lazy.test.ts`: **11/11 PASS (5× repeats of all 4 hull-walk suites = 20/20 + 7/7 `systems-lazy`) in `1.49 s`**.
  - **Sim tick budget (`measureBudget`, 5 rounds, 1 warmup):** `1,024` steady-state hull-walk ticks = **`0.270–0.406 ms` raw / normalised (`0.26–0.40 µs/tick`, `factor=1.00`)**, well inside the `2 ms` real / `20 ms` Rule-9 CI budget.
- **Off-GPU `pnpm check --browser=none --no-shared-browser`:** recorded on the commit in the PR description.

## Follow-ups before Ready for Review

1. Once `PR #5149` (`#4951` `worldgen-hull`) lands on `main`, merge `origin/main`, remove the local mirror types in `hull-surface-mirror.ts`, wire default `HullSurfaceSampler` + `HullHatchesProvider` directly to `@arcward/worldgen` (`hullSurfaceInto` + `hullHatchesNear`), add an integration test over real `worldgen` `amber-hollow` hull terrain + hatches, update `docs/design/60-the-hull-walk.md` "As built", and run final `[chromium-slot]` uncached `pnpm check`!

## Update after `#4951` merged (`PR #5149`)

- Merged `origin/main`; `hull-surface-mirror.ts` became `hull-surface.ts`, which now re-exports `@arcward/worldgen`'s `HullHatch` / `HullSurfaceSample` / `HULL_WALK_FLAG` and adds `createWorldgenHullSampler` / `createWorldgenHatchesProvider` (via `sharedRingContext`). With no sampler attached, the walk uses the ring's real generated underside and hatches; partial specs keep the flat stand-in. Sim's public exports no longer duplicate worldgen's hull names.
- New test walks `amber-hollow`'s real underside from `hullHatches(ctx, 0)[0]` for 6 s (feet match `hullSurface` to `1e-9 m`, no release), jumps, is caught and reeled back to that hatch (`jump`, `engaged`, `arrived`), and cycles back in to the undercroft chamber. `5/5` tests, `--repeats 2`.
- `docs/design/60-the-hull-walk.md` "As built" now covers the sim.
