// Barrel entry for G10 The hull walk (`packages/worldgen/src/hull`, #4951, design 60).
export { hullFeaturesInSector, hullFeaturesNear } from './features.ts';
export { HULL_HATCH_RECESS_M, hullHatches, hullHatchesNear } from './hatches.ts';
export { hullSurface, hullSurfaceInto } from './surface.ts';
export {
  computeHullDatumM,
  createHullSurfaceSample,
  HULL_FEATURE_KINDS,
  HULL_HATCH_CELL_M,
  HULL_HATCH_RADIUS_M,
  HULL_MATERIAL_IDS,
  HULL_MATERIALS,
  HULL_MAX_SECTOR_FEATURES,
  HULL_PATCH_CELL_M,
  HULL_PLATE_PITCH_M,
  HULL_PRIMARY_RIB_SPACING_M,
  HULL_RADIATOR_CELL_M,
  HULL_RIM_ROOT_START_FRAC,
  HULL_SCAR_CELL_M,
  HULL_SECONDARY_RIB_SPACING_M,
  HULL_SPILL_CELL_M,
  HULL_WALK_FLAG,
  type HullDetail,
  type HullFeature,
  type HullFeatureKind,
  type HullHatch,
  type HullMaterial,
  type HullSector,
  type HullSurfaceSample,
  normalizeHullDetail,
} from './types.ts';
