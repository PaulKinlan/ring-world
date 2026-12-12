// Public exports for packages/ui/src/panels/audio-captions (#1495, #2049, #10443).
export {
  AUDIO_CAPTIONS_CHANGE_EVENT,
  AUDIO_CAPTIONS_STORAGE_KEY,
  AUDIO_MUTE_CHANGE_EVENT,
  AUDIO_MUTE_STORAGE_KEY,
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_CONTROLS_ATTR,
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
  type AudioCaptionCue,
  type AudioCaptionDirection,
  readStoredAudioMuted,
  writeStoredAudioMuted,
} from './captions.ts';
