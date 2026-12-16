// Exact deterministic river hydro-skimmer & continental river-current physics
// (docs/design/01-physics-and-scale.md, docs/design/35-water.md, Refs #173 Mechanic #5).
// Pure IEEE-754 float64 arithmetic with zero banned transcendental/clock/random calls.
export {
  compareHydroSkimmerDirections,
  createHydroSkimmerTelemetry,
  evaluateHydroSkimmer,
  evaluateHydroSkimmerInto,
} from './model-evaluate.ts';
export {
  exactSkimmerHypot2,
  exactSkimmerHypot3,
  exactSkimmerSqrt,
  isFiniteHydroSkimmerPos,
  isValidHydroSkimmerRing,
  offsetHydroSkimmerPosInPlace,
} from './model-math.ts';
export { solveRiverSkimRun } from './model-run.ts';
export { createHydroSkimmerState, stepHydroSkimmer } from './model-step.ts';
