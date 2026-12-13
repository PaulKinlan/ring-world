// Public exports for `@arcward/worldgen` procedural fauna (`docs/tasks/worldgen-fauna.md`).
export { generateFaunaCatalog } from './catalog.ts';
export * from './morphology-genome.ts';
export { placeFaunaCell } from './place.ts';
export {
  type GeneratorFaunaProfile,
  isFaunaPosInOneillWindow,
  isFaunaRingPosInOneillWindow,
  isOneillOptionBFaunaWindow,
  ONEILL_FAUNA_WINDOW_MARGIN_FRAC,
  oneillFaunaBandPairCount,
  resolveFaunaProfileForSpec,
  resolveGeneratorFaunaProfile,
} from './profiles.ts';
export {
  type ActivityCycle,
  FAUNA_CELL_CAP,
  FAUNA_CELL_SIZE_M,
  FAUNA_FLAG,
  type FaunaBodyPlan,
  type FaunaCatalog,
  type FaunaCatalogOptions,
  type FaunaSpecies,
  type FaunaSurface,
  type HerdTile,
} from './types.ts';
