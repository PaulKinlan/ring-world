// Public API for procedural rim-wall vacuum sky-track & spill-mountain ascender audio
// (`packages/audio/src/rim-ascender/`, Refs #173 Mechanic #3).
export { type RimAscenderStats, RimAscenderSynth } from './synth.ts';
export {
  classifyRimAscenderRegime,
  computeRimAscenderTargets,
  DEFAULT_RIM_ASCENDER_SAMPLE,
  describeRimAscenderCue,
  emptyRimAscenderSample,
  mergeRimAscenderSample,
  RIM_ASCENDER_AUDIO_DEFAULT_SEED,
  RIM_ASCENDER_AUDIO_MAX_SPEED_MPS,
  RIM_ASCENDER_AUDIO_PRESSURIZE_DENSITY,
  RIM_ASCENDER_AUDIO_SLEEPER_SPACING_M,
  RIM_ASCENDER_AUDIO_VACUUM_DENSITY,
  type RimAscenderCaptionCue,
  type RimAscenderCueDirection,
  type RimAscenderCueKind,
  type RimAscenderRegime,
  type RimAscenderSample,
  type RimAscenderTargets,
  sanitizeRimAscenderSample,
} from './types.ts';
export { isRimAscenderWasmActive } from './wasm/index.ts';
