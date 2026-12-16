// Public exports for packages/worldgen/src/terrain (#1495, #2049).
export { groundAndWaterBatchInto, heightsBatchInto } from './batch.ts';
export { groundFor } from './ground.ts';
export {
  baseHeightAt,
  classifyMaterial,
  classifyMaterialAtSnowLine,
  evalBaseHeightsInto,
  evalBaseHeightsIntoTs,
  groundAndWaterAt,
  heightAt,
  materialAt,
  octavesForLevel,
  omittedOctaveBound,
  sampleCoarse,
  snowLineForUAbs,
} from './layers.ts';
export { type RaycastHit, raycastGround } from './raycast.ts';
export { generateTile } from './tile.ts';
