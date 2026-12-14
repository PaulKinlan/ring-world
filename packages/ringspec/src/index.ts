// @arcward/ringspec: Seed plus overrides to a complete, valid RingSpec, with physics coupling and corrections.
// Public entry point. Other packages may import only from here.

export {
  AXIAL_LAMP_WALL_IRRADIANCE_W_M2,
  CYLINDER_BANDED_GENERATOR,
  CYLINDER_HABITAT_GENERATOR,
  type CylinderDayClock,
  cylinderDayClock,
  cylinderGeneratorFor,
  cylinderLightSourcesFor,
  cylinderSourcesFor,
  MIRROR_45_MAX_TILT_RAD,
} from './cylinder.ts';
export {
  CLASS_ATMOSPHERE_FLAG,
  parseTerrainVersionParam,
  type RingSpecOptions,
  type RingSpecResult,
  ringSpecFromName,
  ringSpecFromSeed,
} from './generate.ts';
export {
  isValidSectorIndex,
  type Place,
  placeFromAddress,
  ringKey,
  type SectorCoords,
  type SectorDecoder,
  type SectorEncoder,
  type SectorGridCounts,
  type SectorLocation,
  sectorCounts,
  sectorOf,
  sectorOffsetAt,
  sectorSizeM,
  wrapRingAbsS,
} from './key.ts';
export { cylinderPresets, presets } from './presets.ts';
