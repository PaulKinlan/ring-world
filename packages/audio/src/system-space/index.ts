// Barrel exports for opt-in Wave M6-A/B System-Space Acoustics (`?flags=system-space`, #1441).
export {
  AUDIO_SYSTEM_SPACE_CUE_EVENT,
  createSystemSpaceCueTracker,
  evaluateSystemSpaceCues,
  formatSystemSpaceEventCue,
  SYSTEM_SPACE_CUE_COOLDOWN_MS,
  type SystemSpaceCueEvent,
  type SystemSpaceCueKind,
  type SystemSpaceCueTracker,
} from './cues.ts';
export {
  type CreateSystemSpaceAudioOptions,
  createSystemSpaceAudioController,
  type SystemSpaceAudioController,
  type SystemSpaceAudioFrame,
  type SystemSpaceAudioStats,
} from './player.ts';
export {
  computeSystemSpaceMixTargets,
  DEFAULT_SYSTEM_SPACE_AUDIO_PARAMS,
  emptySystemSpaceAudioParams,
  emptySystemSpaceMixTargets,
  isSystemSpaceAudioActive,
  isSystemSpaceAudioPhase,
  isSystemSpaceEventKind,
  mergeSystemSpaceAudioParams,
  SYSTEM_SPACE_AUDIO_FLAG,
  SYSTEM_SPACE_AUDIO_PHASES,
  SYSTEM_SPACE_EVENT_KINDS,
  type SystemSpaceAudioEventKind,
  type SystemSpaceAudioParams,
  type SystemSpaceAudioPhase,
  type SystemSpaceMixTargets,
  type SystemSpaceSnapshotAudioInput,
  sanitizeSystemSpaceAudioParams,
  systemSpaceParamsFromSnapshot,
} from './types.ts';
export { SystemSpaceVoice } from './voice.ts';
