// Narrow static-import boot shim for `apps/web/src/audio/world-probe.worker.ts` (#4765).
// Preserves `bootstrapSeededWorker` `@arcward/detmath` seeding order while letting Rolldown
// tree-shake unused `@arcward/worldgen` modules (and all 26 non-default world generators).
export {
  baseFoundationHeightAt,
  caveEntrancesNear,
  caveSampleInto,
  climateInto,
  createClimateSample,
  createWater,
  ensureGeneratorForSpec,
  featuresNear,
  heightAt,
  materialAt,
  modelSitesFor,
  needsWorldGeneratorLoad,
  plantCover,
  ringContext,
  stationsNear,
} from '@arcward/worldgen';
