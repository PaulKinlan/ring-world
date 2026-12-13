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
  type RingSpecOptions,
  type RingSpecResult,
  ringSpecFromName,
  ringSpecFromSeed,
} from './generate.ts';
export { ringKey, sectorSizeM } from './key.ts';
export { cylinderPresets, presets } from './presets.ts';
