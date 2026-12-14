// Public exports for packages/worldgen/src/life/edibility (task worldgen-edible-life).
export {
  type ArrivalProvince,
  type Edibility,
  type EdiblePart,
  edibilityOf,
  MIN_ARRIVAL_SAFE_FOODS,
  type RingEdibility,
  ringEdibility,
} from './edibility.ts';
export { createEdibleHits, type EdibleHit, edibleNear } from './edible-near.ts';
export { type WaterSafety, waterSafetyAt } from './water-safety.ts';
