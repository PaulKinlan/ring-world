# Ringworld Flycycle Canyon Slalom & Thermal Vortex Course Generator (`packages/sim/src/slalom-course`)

**Tool / Model:** `player-controller` (`antigravity`, `gemini-flash-next`)
**Branch:** `antigravity/feat-sim-flycycle-slalom-and-thermals-course`
**Ref:** `Refs #2119` (`0` edits to `packages/sim/src/index.ts`, `packages/core`, or `pnpm-lock.yaml`)

## Implementation

- **`packages/sim/src/slalom-course/types.ts`:** Types & physical constants for slalom gates (`chevron`, `shear-ring`, `apex-boost`), thermal vortex cores, swirl crosswind shear, and reusable zero-allocation session state/output structs.
- **`packages/sim/src/slalom-course/course.ts`:** Deterministic `generateSlalomCourse(...)` seeded via 64-bit SplitMix64 (`0` unseeded randomness), canyon-trough contour seeking, wrap-safe `fromAbsS`/`deltaPosS`/`floorMod` crossing `s = 0 / C` seams, cylinder cap (`±0.38 * W`) & ceiling (`0.84 * R`) bounds, and strict O'Neill Option B glass window-strip exclusion (`bands=6` & `bands=3`, folded safely inside habitable `[0.03, 0.47]` land bands).
- **`packages/sim/src/slalom-course/session.ts`:** Zero-allocation `stepSlalomSessionInto(...)` evaluator with swept-segment `deltaPosS` gate capture/overshoot miss detection, combo/par scoring, radial thermal vortex updraft & swirl crosswind shear, vacuum damping (`<= 0.02`), and `reducedMotion` (`0.55x`) crosswind calming.
- **`packages/sim/src/slalom-course/slalom-course.test.ts`:** Unit tests covering determinism, `s = 0 / C` seam wrapping, Option B (`bands=6` & `3`) land-strip containment + cap/ceiling limits, vortex physics, vacuum/reducedMotion behavior, miss/completion transitions, and `@arcward/perfkit` Rule-9 `measureBudget`.

## Checks

- `biome check` (`packages/sim/src/slalom-course` + log): `Checked 4 files`, `0` issues
- `@arcward/sim` `tsc --noEmit`: `0` errors
- `@arcward/sim` `vitest run --project node src/slalom-course/slalom-course.test.ts`: `1/1` file, `3/3` passed (`stepSlalomSessionInto normalised=5958.0 ns/step (0.00596 ms/step, budget 0.02 ms, 10x guard 0.2 ms)`)
- `@arcward/sim` `vitest run --project node`: `63 passed | 1 pre-existing skipped (water/capture.test.ts)` (`506 passed | 1 skipped`) in `11.54s`
- `node tools/check/src/cli.ts`: `16/16` checks passed
- `@arcward/web` `vite build`: built cleanly in `2.32s`
