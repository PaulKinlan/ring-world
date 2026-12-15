// Boot shim for `apps/web/src/workers/worldgen.ts` (#4765, #5377 Phase A.5).
// Loaded dynamically inside `bootstrapSeededWorker` so `@arcward/detmath` seeding runs first,
// Rolldown tree-shakes unused `@arcward/worldgen` exports, and dedicated workers wire OPFS tile caching.
import type { GenJob, GenResult, WorkerScope } from '@arcward/core';
import {
  startWorldgenWorker as startBaseWorldgenWorker,
  type WorldgenJobHandler,
  type WorldgenWorkerHandle,
} from '@arcward/worldgen';
import { withStartViewSidebandScope } from './start-view-sideband.ts';
import {
  type WorldgenOpfsHandle,
  type WorldgenOpfsOptions,
  withWorldgenOpfsScope,
} from './worldgen-opfs.ts';

export function startWorldgenWorker(
  scope: WorkerScope,
  handlers?: Map<string, WorldgenJobHandler<GenJob, GenResult>>,
  opfsOpts?: WorldgenOpfsOptions,
): WorldgenWorkerHandle & { readonly opfs: WorldgenOpfsHandle } {
  return withStartViewSidebandScope(scope, (sidebandScope) =>
    withWorldgenOpfsScope(
      sidebandScope,
      (wrappedScope) => startBaseWorldgenWorker(wrappedScope, handlers),
      opfsOpts,
    ),
  );
}
