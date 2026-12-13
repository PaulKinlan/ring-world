// Public barrel for the modular parametric fauna spline-kit assembler (`#5675`).
export {
  MAX_FAUNA_SPECIES_SLOTS,
  ModularFaunaAtlas,
  type ModularFaunaAtlasStats,
  type ModularFaunaSpeciesSpec,
  type ModularSpeciesSlot,
  NO_MODULAR_FAUNA_FLAG,
  skinLayerForBodyPlan,
} from '../modular-atlas.ts';
export type {
  DorsalOrnamentKind,
  FaunaPatternKind,
  HeadCrestKind,
  LegStance,
  MorphologyDorsalOrnament,
  MorphologyGenome,
  MorphologyHeadProfile,
  MorphologyLimbTopology,
  MorphologySpineProfile,
  MorphologySurfaceMaterial,
  MorphologyWingOrFin,
  SkullShape,
  TailTipKind,
  WingOrFinKind,
} from '../types.ts';
export {
  assembleModularFaunaMesh,
  computeLodBudget,
  MODULAR_FAUNA_LOD_TRI_LIMITS,
  type ModularFaunaBounds,
  type ModularFaunaMesh,
} from './assemble.ts';
export {
  type BodyMountPoints,
  buildBodySpine,
  type LimbSocket,
  type LodBudget,
} from './parts-body.ts';
export { buildHeadAndSensors } from './parts-head.ts';
export { buildLimbsAndFoils } from './parts-limbs.ts';
export {
  createSampleMorphologyGenome,
  DORSAL_ORNAMENT_KINDS,
  HEAD_CREST_KINDS,
  hashMorphologyGenome,
  LEG_STANCES,
  type SampleGenomePhysics,
  SKULL_SHAPES,
  TAIL_TIP_KINDS,
  WING_OR_FIN_KINDS,
} from './sample-genomes.ts';
export {
  type AirfoilOptions,
  type AirfoilStation,
  addAirfoil,
  addEllipsoid,
  addPlate,
  addRing,
  addSplineTube,
  type EllipsoidOptions,
  type PlateOptions,
  type RingOptions,
  SplineMeshBuilder,
  type TubeOptions,
  type TubeStation,
  type Vec3,
} from './spline-kit.ts';
