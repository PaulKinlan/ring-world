// Shared foliage translucency, leaf-clump detail, far-forest continuity, and periodic wind (#162).
export {
  DEFAULT_IMPOSTOR_FADE_END_M,
  DEFAULT_IMPOSTOR_FADE_START_M,
  FOLIAGE_WGSL,
  type FoliageClumpResult,
  farForestTerrainColor,
  foliageClumpDetail,
  type ReadonlyVec3,
  shadeFoliage,
  VEGETATION_LOOK_WGSL,
} from './foliage.ts';
export {
  DEFAULT_WIND,
  type Vec2Tuple,
  type Vec3Tuple,
  WIND_PERIOD_M,
  WIND_WGSL,
  type WindUniform,
  windAt,
  windBladeDisplacement,
  windOffset,
  windTreeDisplacement,
  wrapWindOriginPos,
  wrapWindOriginSU,
} from './wind.ts';
