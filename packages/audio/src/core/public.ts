// Public exports for packages/audio/src/core (#1495, #2049).
export {
  AUDIO_FLAG,
  type AudioHandle,
  type AudioStats,
  type StartAudioOptions,
  startAudio,
  UNDERRUN_POLL_MS,
} from '../start.ts';
export {
  FIXED_STRENGTH,
  windCutoffHz,
  windGain,
  windStrength,
} from '../wind-params.ts';
