// Public exports for packages/sim/src/soaring (#331, #2219).
export {
  type CrossCountryState,
  computeGlideReach,
  createCrossCountryState,
  createVariometerState,
  DEFAULT_GLIDER_CRUISE_MPS,
  DEFAULT_GLIDER_NOMINAL_LD,
  type GlideReachQuery,
  type GlideReachResult,
  MAX_EFFECTIVE_GLIDE_LD,
  resetVariometerState,
  stepCrossCountrySession,
  stepVariometer,
  type ThermalCenteringHint,
  type VarioAudioCue,
  type VarioAudioMode,
  type VariometerInput,
  type VariometerState,
} from './computer.ts';
export {
  isSoaringPosOnOptionBWindow,
  isSoaringRingVacuum,
  resolveSoaringOptionBBandPairs,
  SOARING_OPTION_B_WINDOW_MARGIN,
  snapSoaringTargetToLandStripInto,
  wrapSoaringAbsS,
  wrapSoaringPosInto,
} from './option-b.ts';
