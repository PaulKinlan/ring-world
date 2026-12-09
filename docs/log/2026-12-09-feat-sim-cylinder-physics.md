# 2026-12-09 — `#2219` O'Neill Cylinder Interior Physics (`packages/sim/src/cylinder-physics/`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-cylinder-physics`
- **Issue:** Refs `#2219` (O'Neill Cylinders Interior Physics)

## Summary
Added a pure, deterministic, unit-checked rotating-habitat interior physics module in `packages/sim/src/cylinder-physics/` derived from `docs/design/01-physics-and-scale.md` and `docs/design/36-oneill-cylinders.md` (strictly dormant / standard gravity on open rings where `spec.ends !== 'caps'`):

1. **`packages/sim/src/cylinder-physics/physics.ts` & `public.ts` (exported via generated `packages/sim/src/index.ts`):**
   - **Altitude-Dependent Centrifugal Gravity (`effectiveGravityAt(spec, altitudeM, spinwardSpeedMps = 0)`):**
     - `g(h, v_s) = g_0 * clamp(1 - h / R, 0, 1) * (1 + v_s / v_rim)^2` (m/s²).
     - Linearly tapers from `g_0` at hull floor `h = 0` to exact `0` at the central rotation axis `h >= R` (zero axis singularity).
     - Spinward motion (`v_s > 0`) increases apparent weight; anti-spinward motion (`v_s < 0`) reduces apparent weight (exact weightlessness at `v_s = -v_rim`).
     - Strictly returns constant surface gravity `g_0 = spec.gravityG * G0` on open rings (`ends !== 'caps'`).
   - **Exact Right-Handed Coriolis Acceleration (`coriolisAcceleration(spec, vel, options?)`):**
     - In Arcward's right-handed local cylinder frame `(s, u, h)` (`s` spinward, `u` axial, `h` radial inward toward axis), `omegaVec = -omega * uHat` gives `-2 * (omegaVec x v) = (+2 * omega * v_h, 0, -2 * omega * v_s)`.
     - Rising drifts spinward (`+s`); falling drifts anti-spinward (`-s`); spinward motion feels heavier (`-h`); anti-spinward feels lighter (`+h`); axial motion along `u` experiences zero Coriolis acceleration.
     - Scaled by configurable `comfortScale` (`clamp(0..1)`, default `DEFAULT_CORIOLIS_COMFORT_SCALE = 0.35`) and strictly `{ as: 0, au: 0, ah: 0 }` on open rings.
   - **Axial Zero-G Transition Helper (`axialMicrogravityState(spec, altitudeM, options?)`):**
     - Reports `active`, `radialFraction`, `zeroGFactor` (`0` ground -> `1` axis), `zone` (`'surface' | 'low-g' | 'micro-g' | 'zero-g'`), `effectiveGravityMps2`, `effectiveGravityG`, `angularVelocityRadS`, `localSpinSpeedMps`, and `coriolisDeflectionHint` (`couplingRadS`, `intensity`, `riseDriftSign`, `weightShiftAt10Mps`) for craft/glider & HUD consumers.
2. **`packages/sim/src/cylinder-physics/physics.test.ts`:**
   - Pins strict dormancy across all 4 open-ring presets (`small`, `bishop`, `orbital`, `great`), exact analytical centrifugal gravity & spinward weight shift on `cylinderPresets.islandThree` (`R ~= 3,259.49 m`, `1 g`), `cylinderPresets.rama` (`R ~= 7,822.78 m`, `0.7 g`), and synthetic `R = 3,260 m` / `R = 8,000 m` specs, exact Coriolis sign conventions & comfort clamping, axial microgravity zone transitions & non-finite guards, and Rule-9 CPU budget.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **PASS** (`14/14` repo checks including `exports`, `layers`, `perf-now`).
- `biome check` (`4` files): **PASS** (`0` errors, `0` warnings).
- `tsc -p packages/sim/tsconfig.json --noEmit`: **PASS** (`0` errors).
- `@arcward/sim` Vitest (`src/cylinder-physics/physics.test.ts` + core/traversal suites): **PASS**.
- `measureBudget` combined eval (`effectiveGravityAt + coriolisAcceleration + axialMicrogravityState`): **`0.0752 us/eval`** normalised (`0.752 ms` per `10,000` evals, `runnerFactor = 1.00`, `13×` headroom vs `1 us` real budget).
