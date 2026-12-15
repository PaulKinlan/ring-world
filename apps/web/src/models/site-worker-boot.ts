// Narrow static-import boot shim for `apps/web/src/models/site-worker.ts` (#4765).
// Preserves `bootstrapSeededWorker` `@arcward/detmath` seeding order while letting Rolldown
// tree-shake unused `@arcward/worldgen` modules (and all 26 non-default world generators).
export {
  ensureGeneratorForSpec,
  loneOutpostSitesFor,
  modelSitesFor,
  needsWorldGeneratorLoad,
  ringContext,
} from '@arcward/worldgen';
