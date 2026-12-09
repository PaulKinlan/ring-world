// Barrel exports for Wave M4-C Modular Building (`?flags=building`, #1370).
export {
  BUILDING_PART_SPECS,
  getBuildingPartSpec,
  isValidBuildingPartKind,
} from './catalog.ts';
export {
  createBuildingInstanceBuffer,
  evaluateEnclosedShelterInto,
  RingBuildingLog,
  snapBuildingGridPos,
} from './log.ts';
export {
  buildingEnabled,
  exportWorldBuildingSnapshot,
  getBuildingInstanceBuffer,
  getBuildingLog,
  getBuildingState,
  importWorldBuildingSnapshot,
  placeWorldBuildingPart,
  removeWorldBuildingPart,
  setBuildingEnabled,
  setBuildingGround,
  system,
} from './system.ts';
export {
  BUDGET_BUILDING_TICK_MS,
  BUILDING_FLAG,
  BUILDING_GRID_M,
  BUILDING_MAX_PARTS,
  BUILDING_MAX_SLOPE_RAD,
  BUILDING_PART_KIND_ID,
  BUILDING_PART_KINDS,
  BUILDING_SHELTER_RADIUS_M,
  BUILDING_SNAPSHOT_VERSION,
  BUILDING_STEP_H_M,
  type BuildingPartInstanceBuffer,
  type BuildingPartKind,
  type BuildingPartRecord,
  type BuildingPartSpec,
  type BuildingPlaceOutcome,
  type BuildingPlaceRequest,
  type BuildingRejectReason,
  type BuildingSerializedPart,
  type BuildingShelterEvaluation,
  type BuildingSnapshot,
  type BuildingStateSnapshot,
  MAX_BUILDING_PLACE_REACH_M,
} from './types.ts';
