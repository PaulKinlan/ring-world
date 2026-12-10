// Public surface of `packages/audio/src/hydro-skimmer/` (Refs #173 Mechanic #5).
export { HydroSkimmerSynth } from './synth.ts';
export {
  classifyHydroSkimmerRegime,
  computeEffectiveTakeoffSpeedMps,
  computeHydroSkimmerTargets,
  DEFAULT_HYDRO_SKIMMER_SAMPLE,
  describeHydroSkimmerCue,
  emptyHydroSkimmerSample,
  HYDRO_SKIMMER_CAVITATION_WARN_MARGIN,
  HYDRO_SKIMMER_FOIL_CRUISE_MPS,
  HYDRO_SKIMMER_FOIL_TAKEOFF_MPS,
  HYDRO_SKIMMER_VACUUM_DENSITY,
  type HydroSkimmerCaptionCue,
  type HydroSkimmerCueDirection,
  type HydroSkimmerCueKind,
  type HydroSkimmerRegime,
  type HydroSkimmerSample,
  type HydroSkimmerStats,
  type HydroSkimmerTargets,
  mergeHydroSkimmerSample,
  sanitizeHydroSkimmerSample,
} from './types.ts';
