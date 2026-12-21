// Direct workspace re-exports and local web render-sync constant for `?flags=building`
// (docs/tasks/web-building-flag.md, #1382). Wired directly to `@arcward/sim` (`#1370`) & `@arcward/ui` (`#1383`).

export type {
  BuildingAudioCueEvent,
  BuildingAudioParams,
  BuildingAudioTriggerAction,
  StartBuildingAudioOptions,
} from '@arcward/audio';
export {
  BUILDING_FLAG,
  BUILDING_GRID_M,
  BUILDING_MAX_PARTS,
  BUILDING_PART_KIND_ID,
  BUILDING_PART_KINDS,
  BUILDING_SHELTER_RADIUS_M,
  BUILDING_STEP_H_M,
  type BuildingPartInstanceBuffer,
  type BuildingPartKind,
  type BuildingPartRecord,
  type BuildingShelterEvaluation,
  type BuildingShelterEvaluation as EnclosedShelterStatus,
  type BuildingStateSnapshot,
  createBuildingInstanceBuffer,
  isValidBuildingMaterial,
  snapBuildingGridPos,
} from '@arcward/sim';
export {
  BUILDING_ACTION_EVENT,
  BUILDING_HUD_EVENT,
  BUILDING_READY_EVENT,
  type BuildingActionDetail,
  type BuildingHudDetail,
  normalizeBuildingYawDeg,
} from '@arcward/ui';

export const BUILDING_RENDER_EVENT = 'arcward:building-render';
export const BUILDING_AUDIO_CUE_EVENT = 'arcward:building-audio-cue';

/** Per-instance preview/pulse mode matching `@arcward/render` `building` (`stateMeta.w`). */
export const BUILDING_PREVIEW_NONE = 0;
export const BUILDING_PREVIEW_VALID = 1;
export const BUILDING_PREVIEW_BLOCKED = 2;
export const BUILDING_PREVIEW_PLACED = 3;

export type BuildingPreviewMode =
  | typeof BUILDING_PREVIEW_NONE
  | typeof BUILDING_PREVIEW_VALID
  | typeof BUILDING_PREVIEW_BLOCKED
  | typeof BUILDING_PREVIEW_PLACED;
export {
  BUILDING_BIOME_HINTS,
  BUILDING_HINT_GENERATORS,
  type BuildingBiomeMaterialHint,
  hasCuratedBuildingBiomeHint,
  resolveBuildingBiomeMaterialHint,
} from './biome-hints.ts';
export {
  BUILDING_ENCLOSURE_EVENT,
  BUILDING_ENCLOSURE_RADIUS_M,
  type BuildingEnclosureDetail,
  type BuildingEnclosureMaterial,
  type BuildingOptionBStripInfo,
  type BuildingPlacementValidation,
  classifyBuildingOptionBStrip,
  resolveBuildingOptionBPairCount,
  resolveBuildingOptionBStripCount,
} from './enclosure.ts';
