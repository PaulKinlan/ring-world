// Static-import bench render worker bootstrap loaded dynamically after detmath seeding (#4765).
import { absS, type WorkerScope } from '@arcward/core';
import { type RenderWorker, startRenderWorker } from '@arcward/render';
import { linkWorldgen } from '../../integration/worldgen-link.ts';

export function bootBenchRenderWorker(scope: WorkerScope): RenderWorker {
  let worker: RenderWorker | null = null;
  worker = startRenderWorker(
    scope,
    linkWorldgen({ getFocusS: () => (worker?.renderer ? absS(worker.renderer.view) : 0) }),
  );
  return worker;
}
