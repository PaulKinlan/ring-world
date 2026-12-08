// @arcward/audio: AudioWorklet sound. M1: a wind skeleton.
// Public entry point. Other packages may import only from here.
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
