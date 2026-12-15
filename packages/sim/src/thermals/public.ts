// Public exports for packages/sim/src/thermals (#1495, #2049).
export {
  collectThermalColumns,
  conditionStrengthFactor,
  createThermalSample,
  evaluateTerminatorThermal,
  evaluateThermalField,
  isThermalPosInOneillWindow,
  MAX_THERMAL_OPTION_B_PAIRS,
  resolveThermalOptionBBandPairs,
  resolveThermalOptionBLandNudgeDir,
  THERMAL_OPTION_B_WINDOW_MARGIN_FRAC,
  wrapThermalAbsS,
  wrapThermalDeltaS,
} from './field.ts';
export {
  createGliderState,
  GLIDER_OPTION_B_WINDOW_FLOOR_M,
  GLIDER_OPTION_B_WINDOW_NUDGE_MPS2,
  stepThermalGlide,
} from './glide.ts';
export {
  getGliderState,
  getThermalState,
  setThermalsFeatureSource,
  setThermalsGround,
  setThermalsReducedMotion,
} from './state.ts';
/** Opt-in `thermals` sim system for main-thread shadow worlds without `discoverSystems` (#6309). */
export { system as thermalsSystem } from './system.ts';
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
