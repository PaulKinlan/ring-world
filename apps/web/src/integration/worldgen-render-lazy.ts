// The render worker's `@arcward/worldgen` surface (#6538). Only `worldgen-lazy.ts` imports this
// module, and only through a dynamic `import()`, so `workers/render-boot.ts` and its Frame-1
// static closure never pull worldgen terrain layers, inland water, waterfall networks, groves or
// the tree of life. Keep this the single place the render worker names worldgen runtime values.
export {
  addPackedNetworkToOverview,
  applyInlandWater,
  baseHeightAt,
  createOverviewInlandWaterForSpec,
  deriveFloraGrammar,
  deriveRingProvinceMutations,
  ensureGeneratorForSpec,
  generateTreeOfLife,
  generatorForSpec,
  groveOverviewPatches,
  needsWorldGeneratorLoad,
  overviewProvinceAt,
  overviewProvinceCount,
  overviewStartColumn,
  overviewWaterJob,
  ringContext,
  TREE_OF_LIFE_FLAG,
  unpackNetwork,
} from '@arcward/worldgen';
export { encodeInland, restoreInland } from './worldgen-link/inland-checkpoint.ts';
