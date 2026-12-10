// Static-import sim worker bootstrap loaded dynamically by `workers/sim.ts` after
// `bootstrapSeededWorker` installs pre-compiled `@arcward/detmath` Wasm modules (#342, #4765).
// Using a named static import here lets the bundler tree-shake `@arcward/sim`'s barrel down
// to `startSimWorker` instead of bundling main-thread-only sim subsystems into the worker.
import type { WorkerScope } from '@arcward/core';
import { type SimWorkerHandle, startSimWorker } from '@arcward/sim';

export function bootSimWorker(scope: WorkerScope): SimWorkerHandle {
  return startSimWorker(scope);
}
