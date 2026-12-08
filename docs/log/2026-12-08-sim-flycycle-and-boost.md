# 2026-12-08 — M2 `sim-flycycle-and-boost`: Flycycle, personal craft, suit boost, and rotating-ring flight physics (#615)

**Tool / model:** Antigravity (`gemini-4-neon`)  
**Issue:** #615 (`Refs #331`)  
**Task spec:** `docs/tasks/sim-flycycle-and-boost.md`  
**Branch:** `antigravity/feat-sim-flycycle-and-boost`

## What was built

Implemented the opt-in `?flags=craft` personal traversal physics module and auto-discovered sim system strictly inside `packages/sim/src/craft/**` with additive re-exports in `packages/sim/src/index.ts` (zero edits to `packages/core`, `packages/input`, `packages/transport`, `packages/sim/src/player/**`, `packages/sim/src/fly/**`, or `pnpm-lock.yaml`):

- `packages/sim/src/craft/types.ts`: `CRAFT_FLAG`, `CraftTier`, `MountedCraftTier`, `CraftControls`, `CraftState`, `CraftAccel`, and `CraftTierParams`.
- `packages/sim/src/craft/tuning.ts`: provisional `DEFAULT_CRAFT_TUNING` for `'suit'`, `'flycycle'`, and `'ship'` plus safety envelopes (`MIN_AXIS_CLEARANCE_M = 1_000`, `RIM_MARGIN_M = 50`, `EARTH_SCALE_HEIGHT_M = 8_500`, `AIR_THICKNESS_1G_M = 30_000`, `ATMOSPHERE_FADE_FRACTION = 0.15`, `MAX_COMFORT_ROLL_RAD = 0.22`, `REDUCED_MOTION_ROLL_SCALE = 0.25`, `SUIT_DASH_UP_MPS = 7.0`).
- `packages/sim/src/craft/physics.ts`: pure `RingSpec`-driven `ringGravityMps2`, `ringOmegaRadS`, `craftAirThicknessM`, smooth cubic-Hermite-tapered `airDensityAt` (exact `0` on vacuum rings and at/above atmosphere top), and exact rotating-frame cylindrical acceleration `rotatingFrameAccel` (`aS = 2*omega*velH + (velS*velH)/r_eff`, `aU = 0`, `aH = -v_theta^2/r_eff`).
- `packages/sim/src/craft/step.ts`: zero-allocation in-place RK2 (midpoint) integrator with adaptive substepping (`1..16`), effective support queries over both `Ground` and surface `Water` (`lake`/`river`, ignoring `groundwater`), suit mid-air dash with solid `ground.sweepCapsule` sweeps, critically damped flycycle hover + trim + ridge-hop + comfort-clamped banking roll, and personal ship atmospheric-to-ballistic transition with speed cap `max(2000, 1.05 * vSpin)`.
- `packages/sim/src/craft/state.ts` & `packages/sim/src/craft/system.ts`: WeakMap per-world `CraftRuntime`, auto-discovered `system` (`name: 'craft'`, `order: 120`), strict zero-allocation fast-path when `?flags=craft` is absent, full precedence for `'fly'` mode (`flyToggle`, `wheelAccum`) and scripted `world.path`, `wasAirborne` double-jump latch and `suitDashActive` velocity-preserving airborne handoff, external teleport / `setRing` discontinuity detection, and lifecycle-only `obs.event` (`craft.tier`, `craft.mount`, `craft.dismount`, `craft.boost.start`).
- `packages/sim/src/craft/{physics,step,system}.test.ts`: comprehensive deterministic unit, conservation, seam-wrap, hover/water, ship, suit-boost, lifecycle, NaN-hardening, and CPU budget tests.

## Measurements

Taken with `pnpm --filter @arcward/sim exec vitest run --project node src/craft/` (Node 22 on Apple Silicon):

- **Vacuum ballistic conservation (600 ticks @ 60 Hz on `bishop`, `velS = -0.5 * v_spin`, `velH = 200 m/s`, `velU = 75 m/s`):**
  - Specific angular momentum relative drift `relL`: **`5.999e-13`** (budget `< 1e-4`)
  - Specific kinetic energy relative drift `relE`: **`1.219e-12`** (budget `< 1e-4`)
- **Steady-state `stepCraft` CPU mean (10,000 ticks, after 500-tick JIT warmup):**
  - `flycycle`: **`0.75–1.11 µs/tick`** (budget `< 100 µs`, 10× CI guard `1,000 µs`)
  - `ship`: **`0.69–0.94 µs/tick`** (budget `< 100 µs`, 10× CI guard `1,000 µs`)

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `@arcward/sim` `typecheck` & `lint` (64 files): 0 errors, 0 warnings.
- `@arcward/sim` Node unit tests: 19/19 files, 142/142 tests passed (including `physics.test.ts` 3/3, `step.test.ts` 6/6, `system.test.ts` 4/4).
- `TURBO_SCM_BASE=origin/main pnpm check`: passed all affected tasks (`@arcward/sim` + `@arcward/web` Node + Chromium).
