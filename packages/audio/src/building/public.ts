// Public exports for packages/audio/src/building (#1495, #2049).
export {
  type BuildingAudioHandle,
  type BuildingAudioStats,
  type StartBuildingAudioOptions,
  startBuildingAudio,
} from './start.ts';
export {
  AUDIO_BUILDING_FLAG,
  BUDGET_BUILDING_AUDIO_BLOCK_MS,
  BUILDING_PART_AUDIO_KINDS,
  type BuildingAudioCueEvent,
  type BuildingAudioParams,
  type BuildingAudioTriggerAction,
  type BuildingPartAudioKind,
  emptyBuildingAudioParams,
  formatBuildingCue,
  isBuildingPartAudioKind,
  mergeBuildingAudioParams,
  sanitizeBuildingAudioParams,
} from './types.ts';
export { BuildingVoice } from './voice.ts';
