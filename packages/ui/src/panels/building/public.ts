// Public exports for packages/ui/src/panels/building (#1495, #2049).
export { type BuildingPanelHandle, mountBuildingPanel } from './panel.ts';
export {
  BUILDING_ACTION_EVENT,
  BUILDING_FLAG,
  BUILDING_GRID_M,
  BUILDING_HUD_EVENT,
  BUILDING_MAX_PARTS,
  BUILDING_PART_KINDS,
  BUILDING_PART_META,
  BUILDING_READY_EVENT,
  BUILDING_STEP_H_M,
  type BuildingActionDetail,
  type BuildingEnclosedSummary,
  type BuildingHudDetail,
  type BuildingPartKind,
  type BuildingPartMeta,
  normalizeBuildingHudDetail,
  normalizeBuildingYawDeg,
} from './types.ts';
