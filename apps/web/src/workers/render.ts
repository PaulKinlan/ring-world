import type { WorkerScope } from '@arcward/core';
import type { RenderWorker } from '@arcward/render';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';
import { attachRenderWorkerStop } from './render-stop.ts';

let worker: RenderWorker | null = null;
const scope = self as unknown as WorkerScope;
const renderStop = attachRenderWorkerStop(scope, () => {
  const cur = worker;
  worker = null;
  return cur;
});

bootstrapSeededWorker(async () => {
  if (renderStop.isStopped()) return;
  const [
    { absS },
    { startRenderWorker },
    { attachCraftLookaheadRenderBridge },
    { linkWorldgen },
    { attachOverviewPlantsRenderBridge },
    { composeLazyRenderWorkerBridges },
  ] = await Promise.all([
    import('@arcward/core'),
    import('@arcward/render'),
    import('../craft/lookahead.ts'),
    import('../integration/worldgen-link.ts'),
    import('../overview-plants/tinter.ts'),
    import('./render-bridges-lazy.ts'),
  ]);
  if (renderStop.isStopped()) return;
  const worldgenHooks = linkWorldgen({
    getFocusS: () => (worker?.renderer ? absS(worker.renderer.view) : 0),
  });
  attachCraftLookaheadRenderBridge(scope, worldgenHooks);
  attachOverviewPlantsRenderBridge(scope, worldgenHooks);
  worker = startRenderWorker(scope, composeLazyRenderWorkerBridges(scope, worldgenHooks));
});
