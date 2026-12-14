// @arcward/ringspec: Seed plus overrides to a complete, valid RingSpec, with physics coupling and corrections.
// Public entry point. Other packages may import only from here.
export {
  type CylinderDayClock,
  cylinderDayClock,
  cylinderGeneratorFor,
  cylinderLightSourcesFor,
  cylinderSourcesFor,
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
