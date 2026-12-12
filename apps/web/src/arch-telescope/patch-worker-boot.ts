// Narrow static-import boot shim for `apps/web/src/arch-telescope/patch-worker.ts` (#5147).
// Preserves `bootstrapSeededWorker` `@arcward/detmath` seeding order while letting Rolldown
// tree-shake unused `@arcward/worldgen` modules.
export {
  ensureGeneratorForSpec,
  needsWorldGeneratorLoad,
  ringContext,
  telescopePatch,
} from '@arcward/worldgen';
export { nearestTelescopeFeature } from './model.ts';
