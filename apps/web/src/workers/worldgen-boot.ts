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
  scope.addEventListener('message', (ev: MessageEvent<unknown>) => {
    const data = ev.data as Record<string, unknown> | null | undefined;
    if (!data || !Object.hasOwn(data, '__arcwardLandmarkPort')) return;
    if (!(data.port instanceof MessagePort)) return;
    const port = data.port;
    void import('../arch-flight/landmark-service.ts')
      .then(({ serveLandmarks }) => serveLandmarks(port))
      .catch(() => port.close());
  });
  return withStartViewSidebandScope(scope, (sidebandScope) =>
    withWorldgenOpfsScope(
      sidebandScope,
      (wrappedScope) => startBaseWorldgenWorker(wrappedScope, handlers),
      opfsOpts,
    ),
  );
}
