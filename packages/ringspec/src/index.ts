// @arcward/ringspec: Seed plus overrides to a complete, valid RingSpec, with physics coupling and corrections.
// Public entry point. Other packages may import only from here.
export {
  CLASS_ATMOSPHERE_FLAG,
  parseTerrainVersionParam,
  type RingSpecOptions,
  type RingSpecResult,
  ringSpecFromName,
  ringSpecFromSeed,
} from './generate.ts';
export { ringKey, sectorSizeM } from './key.ts';
export { cylinderPresets, presets } from './presets.ts';
