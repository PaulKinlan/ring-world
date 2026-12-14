// Carving the ground to the water (task worldgen-water-carve).

export { clearCarveSet } from './point-cache.ts';
export { clearProvinceCarveCache, type ProvinceCarve, provinceCarve } from './prepare.ts';
export { GULLY_DEPTH_M } from './streams.ts';
export {
  type CarveSet,
  carveInSet,
  carvePoint,
  createCarveSet,
  emptyWaterInfo,
  gatherRegion,
  resetPointCache,
  type WaterInfo,
} from './valley.ts';
