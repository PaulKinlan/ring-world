// Public exports for packages/sim/src/thermals (#1495, #2049).
export {
  collectThermalColumns,
  conditionStrengthFactor,
  createThermalSample,
  evaluateTerminatorThermal,
  evaluateThermalField,
} from './field.ts';
export { createGliderState, stepThermalGlide } from './glide.ts';
export {
  getGliderState,
  getThermalState,
  setThermalsFeatureSource,
  setThermalsGround,
  setThermalsReducedMotion,
} from './state.ts';
export { DEFAULT_THERMAL_TUNING } from './tuning.ts';
export {
  type GliderControls,
  type GliderState,
  RING_THERMALS_FLAG,
  type TerminatorPhase,
  type ThermalColumn,
  type ThermalColumnKind,
  type ThermalFeatureSource,
  type ThermalSample,
  type ThermalSourceKind,
  type ThermalTuning,
} from './types.ts';
