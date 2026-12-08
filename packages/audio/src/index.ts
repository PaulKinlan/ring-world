// @arcward/audio: AudioWorklet sound. M1: a wind skeleton.
// Public entry point. Other packages may import only from here.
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
} from './ambience/params.ts';
export {
  AMBIENCE_SNAPSHOT_BYTES,
  type AmbienceViews,
  ambienceViews,
  createAmbienceBuffer,
  readAmbienceParams,
  writeAmbienceParams,
} from './ambience/shared.ts';
export {
  type AmbienceAudioHandle,
  type AmbienceAudioStats,
  type StartAmbienceOptions,
  startAmbienceAudio,
} from './ambience/start.ts';
export { AMBIENCE_SMOOTH_S, AmbienceVoice } from './ambience/voice.ts';
export {
  AUDIO_FLAG,
  type AudioHandle,
  type AudioStats,
  type StartAudioOptions,
  startAudio,
  UNDERRUN_POLL_MS,
} from './start.ts';
export {
  FIXED_STRENGTH,
  windCutoffHz,
  windGain,
  windStrength,
} from './wind-params.ts';
