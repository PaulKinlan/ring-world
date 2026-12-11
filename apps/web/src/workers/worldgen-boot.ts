// Narrow static-import boot shim for `apps/web/src/workers/worldgen.ts` (#4765).
// Loaded dynamically inside `bootstrapSeededWorker` so `@arcward/detmath` seeding runs first
// while Rolldown tree-shakes unused `@arcward/worldgen` exports (including non-default generators).
export { startWorldgenWorker } from '@arcward/worldgen';
