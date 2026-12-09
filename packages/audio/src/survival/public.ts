// Public exports for packages/audio/src/survival (#1495, #2049).
export {
  type StartSurvivalAudioOptions,
  type SurvivalAudioHandle,
  type SurvivalAudioStats,
  startSurvivalAudio,
} from './start.ts';
export {
  AUDIO_SURVIVAL_FLAG,
  BUDGET_SURVIVAL_AUDIO_BLOCK_MS,
  emptySurvivalAudioParams,
  formatSurvivalCue,
  isSurvivalCueKind,
  mergeSurvivalAudioParams,
  SURVIVAL_CUE_KINDS,
  SURVIVAL_VACUUM_DENSITY,
  type SurvivalAudioCueEvent,
  type SurvivalAudioParams,
  type SurvivalCueKind,
  sanitizeSurvivalAudioParams,
} from './types.ts';
export { SurvivalVoice } from './voice.ts';
