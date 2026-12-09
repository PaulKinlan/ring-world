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
export {
  AMBIENCE_SMOOTH_S,
  AmbienceVoice,
} from './ambience/voice.ts';
export {
  CHIME_MATERIALS,
  CHIME_MIN_WIND_STRENGTH,
  CHIME_SCALES,
  CHIME_TUBE_COUNT,
  type ChimeMaterial,
  type ChimeMaterialProfile,
  type ChimeParams,
  type ChimeScale,
  type ChimeTargets,
  computeChimeTargets,
  DEFAULT_CHIME_PARAMS,
  emptyChimeParams,
  emptyChimeTargets,
  fillScaleFrequenciesHz,
  mergeChimeParams,
  resolveChimeMaterialId,
  resolveChimeScaleId,
  sanitizeChimeParams,
  sanitizeChimeSeed,
  scaleFrequenciesHz,
} from './chimes/params.ts';
export {
  CHIME_SNAPSHOT_BYTES,
  type ChimeViews,
  chimeViews,
  createChimeBuffer,
  readChimeParams,
  readChimeSeq,
  writeChimeParams,
} from './chimes/shared.ts';
export {
  type ChimeAudioHandle,
  type ChimeAudioStats,
  type StartChimeOptions,
  startChimeAudio,
} from './chimes/start.ts';
export { ChimeVoice } from './chimes/voice.ts';
export {
  createSoundscapeCueTracker,
  cueDirectionFromPan,
  evaluateSoundscapeCues,
  SOUNDSCAPE_CUE_COOLDOWN_MS,
  type SoundscapeCueDirection,
  type SoundscapeCueEvent,
  type SoundscapeCueKind,
  type SoundscapeCueTracker,
} from './soundscape/cues.ts';
export {
  AUDIO_SOUNDSCAPE_FLAG,
  computeHighAltitudeFactor,
  computeRimWallPan,
  computeRimWallProximity,
  computeSoundscapeTargets,
  DEFAULT_SOUNDSCAPE_PARAMS,
  emptySoundscapeParams,
  emptySoundscapeTargets,
  MAX_RIM_ZONE_M,
  mergeSoundscapeParams,
  type SoundscapeParams,
  type SoundscapeTargets,
  sanitizeSoundscapeParams,
} from './soundscape/params.ts';
export {
  CAVE_REVERB_MAX_BYTES,
  CAVE_REVERB_MAX_DELAY_S,
  CaveReverb,
} from './soundscape/reverb.ts';
export {
  createSoundscapeBuffer,
  readSoundscapeParams,
  readSoundscapeSeq,
  SOUNDSCAPE_SNAPSHOT_BYTES,
  type SoundscapeViews,
  soundscapeViews,
  writeSoundscapeParams,
} from './soundscape/shared.ts';
export {
  type SoundscapeAudioHandle,
  type SoundscapeAudioStats,
  type StartSoundscapeOptions,
  startSoundscapeAudio,
} from './soundscape/start.ts';
export { SoundscapeVoice } from './soundscape/voice.ts';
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
