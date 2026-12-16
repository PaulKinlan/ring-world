// Carves river valleys and lake basins into the terrain height, and answers what water
// covers any point once the carving is done (design 35, task worldgen-water-carve).
//
// Facade re-exporting the modular water-carve submodules (`valley-types`, `valley-gather`,
// `valley-carve`) with no implementation or runtime overhead.
export { carveInSet, carvePoint, resetPointCache } from './valley-carve.ts';
export { gatherRegion } from './valley-gather.ts';
export {
  BANK_INNER_SLOPE,
  BANK_M,
  type CarveSet,
  createCarveSet,
  emptyWaterInfo,
  type WaterInfo,
} from './valley-types.ts';
