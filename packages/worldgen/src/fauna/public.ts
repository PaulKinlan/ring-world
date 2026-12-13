// Public exports for packages/worldgen/src/fauna (#1495, #2049).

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
  type GeneratorFaunaProfile,
  generateFaunaCatalog,
  type HerdTile,
  isFaunaPosInOneillWindow,
  isFaunaRingPosInOneillWindow,
  isOneillOptionBFaunaWindow,
  ONEILL_FAUNA_WINDOW_MARGIN_FRAC,
  oneillFaunaBandPairCount,
  placeFaunaCell,
  resolveFaunaProfileForSpec,
  resolveGeneratorFaunaProfile,
} from './index.ts';
export * from './morphology-genome.ts';
