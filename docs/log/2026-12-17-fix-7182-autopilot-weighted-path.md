# 2026-12-17 — Autopilot weighted-average forward path & vertical jerk smoothing (#7182)

- **Branch:** `antigravity/fix-7182-autopilot-weighted-path`
- **Issue:** #7182
- **Decision:** [2026-12-17-vehicle-banking-cockpit-and-autopilot-smoothing.md](../decisions/2026-12-17-vehicle-banking-cockpit-and-autopilot-smoothing.md)

## Root Cause

1. `packages/sim/src/autopilot/autopilot/ts-stepper.ts` (and `autopilot-kernel.wat`) took the raw max of 4 probes (`0 / 30 / 90 / 220 m`), snapped `contourTargetAltM` upward instantaneously on any rising bump, and fired `cliffAvoidanceActive` (`climbGain = 1.25`, `climbAlpha = dt * 14`) whenever `aheadMax > h0 + 10` near cruise AGL.
2. `apps/web/src/flight-autopilot/model/session.ts` assigned `session.verticalSpeedMps = guidance.commandedClimbMps` with no vertical acceleration limit and tracked pitch aggressively (`4.5 /s`).

## Changes

- Added `sampleAutopilotCorridorInto` in `packages/sim/src/autopilot/autopilot/geometry.ts`: zero-allocation 7-probe forward terrain corridor (`-60, 0, 30, 90, 150, 220, 340 m`) with exact dyadic weights (`2, 5, 6, 7, 5, 4, 3` / `32` = `1.0`) over ocean-clamped ground heights (`max(0, h)`).
- Updated `ts-stepper.ts`, `wasm-pack.ts`, and `autopilot-kernel.wat` (slot 49 / byte offset 392, compiled via `node packages/sim/src/autopilot/wasm/build.ts` to `3,966 B <= 4,096 B`) to:
  - Target `max(weightedSurfaceH + targetAgl, safeFloorAlt)` instead of raw point-max.
  - Apply smooth bidirectional contour filtering (`riseAlpha = dt * 1.5`, `fallAlpha = dt * 0.85`) clamped below only by `safeFloorAlt` so genuine steep cliffs still clear immediately.
  - Trigger `cliffAvoidanceActive` only for genuine steep terrain walls (`aheadMax - surfaceH0 > 28 m` within clearance margin) with calmer vertical slew (`2.8 /s` normal, `8.0 /s` cliff).
- Updated `apps/web/src/flight-autopilot/model/session.ts` to cap normal vertical acceleration (`12 m/s²`, `6 m/s²` reduced motion; `48 / 24 m/s²` during cliff avoidance) and damp scenic horizon pitch (`2.0 /s`).
- Added regression tests in `packages/sim/src/autopilot/autopilot.test.ts` (including 0-ULP TS/WASM parity over `±25 m` bumpy rolling hills) and `apps/web/src/flight-autopilot/flight-autopilot.test.ts`.

## Measurements

- `autopilot-kernel.wasm`: `3,966 bytes` (`<= 4,096 B` sync-compile limit).
- `stepFlightAutopilot` CPU budget: `0.900 us/step` (budget `50 us/step`).
- `128-craft` batch WASM vs TS: `43.79 us` vs `74.14 us`.
- Over `±25 m` (50 m peak-to-peak) bumpy rolling hills: altitude oscillation damped to `< 8 m` peak-to-peak, `|commandedClimbMps| < 4 m/s`, `cliffAvoidanceActive = false`, vertical acceleration `<= 12 m/s²`.
