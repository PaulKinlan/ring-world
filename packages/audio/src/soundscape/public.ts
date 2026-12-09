// Public exports for packages/audio/src/soundscape (#1495, #2049).
export {
  createSoundscapeCueTracker,
  cueDirectionFromPan,
  evaluateSoundscapeCues,
  SOUNDSCAPE_CUE_COOLDOWN_MS,
  type SoundscapeCueDirection,
  type SoundscapeCueEvent,
  type SoundscapeCueKind,
  type SoundscapeCueTracker,
} from './cues.ts';
export {
  AUDIO_SOUNDSCAPE_FLAG,
  computeCraftAirspeedFactor,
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
} from './params.ts';
export {
  CAVE_REVERB_MAX_BYTES,
  CAVE_REVERB_MAX_DELAY_S,
  CaveReverb,
} from './reverb.ts';
export {
  createSoundscapeBuffer,
  readSoundscapeParams,
  readSoundscapeSeq,
  SOUNDSCAPE_SNAPSHOT_BYTES,
  type SoundscapeViews,
  soundscapeViews,
  writeSoundscapeParams,
} from './shared.ts';
export {
  type SoundscapeAudioHandle,
  type SoundscapeAudioStats,
  type StartSoundscapeOptions,
  startSoundscapeAudio,
} from './start.ts';
export { SoundscapeVoice } from './voice.ts';
