// Public exports for packages/audio/src/ambience (#1495, #2049).
export {
  type AmbienceParams,
  type AmbienceTargets,
  AUDIO_AMBIENCE_FLAG,
  airDensityScale,
  computeAmbienceTargets,
  DEFAULT_AIR_THICKNESS_M,
  DEFAULT_AMBIENCE_PARAMS,
  emptyAmbienceParams,
  emptyAmbienceTargets,
  ringSeedToAudioSeed,
  sanitizeAmbienceParams,
} from './params.ts';
export {
  AMBIENCE_SNAPSHOT_BYTES,
  type AmbienceViews,
  ambienceViews,
  createAmbienceBuffer,
  readAmbienceParams,
  writeAmbienceParams,
} from './shared.ts';
export {
  type AmbienceAudioHandle,
  type AmbienceAudioStats,
  type StartAmbienceOptions,
  startAmbienceAudio,
} from './start.ts';
export { AMBIENCE_SMOOTH_S, AmbienceVoice } from './voice.ts';
