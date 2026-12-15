// Static-import bench render worker bootstrap loaded dynamically after detmath seeding (#4765).
import { absS, type WorkerScope } from '@arcward/core';
import { type RenderWorker, startRenderWorker } from '@arcward/render';
import { linkWorldgen } from '../../integration/worldgen-link.ts';

import { shotFrameScope } from '../shot-frame.ts';

export function bootBenchRenderWorker(scope: WorkerScope): RenderWorker {
  let worker: RenderWorker | null = null;
  worker = startRenderWorker(
    self.name === 'bench-shot-render'
      ? shotFrameScope(scope, () => worker?.renderer?.device ?? null)
      : scope,
    linkWorldgen({ getFocusS: () => (worker?.renderer ? absS(worker.renderer.view) : 0) }),
  );
  return worker;
}
