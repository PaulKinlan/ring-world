// Static-import render worker bootstrap loaded dynamically by `workers/render.ts` after
// `bootstrapSeededWorker` installs pre-compiled `@arcward/detmath` Wasm modules (#342, #4765).
// Using named static imports here lets the bundler tree-shake `@arcward/render`'s barrel down
// to `startRenderWorker` instead of pulling `discoverPasses()` and all 162 optional passes.
import { absS, type WorkerScope } from '@arcward/core';
import { type RenderWorker, startRenderWorker } from '@arcward/render';
import { attachCraftLookaheadRenderBridge } from '../craft/lookahead.ts';
import { linkWorldgen } from '../integration/worldgen-link.ts';
import { attachOverviewPlantsRenderBridge } from '../overview-plants/bridge.ts';
import { composeLazyRenderWorkerBridges } from './render-bridges-lazy.ts';

// Keep CanvasOutput in this single Stage-0 graph. A second lazy renderer
// entry would hoist it into the much larger Stage-1 render-shared chunk.
export { traceGpu } from '../gpu-trace/probe.ts';

export function bootRenderWorker(
  scope: WorkerScope,
  getWorker: () => RenderWorker | null,
): RenderWorker {
  const worldgenHooks = linkWorldgen({
    getFocusS: () => {
      const active = getWorker();
      return active?.renderer ? absS(active.renderer.view) : 0;
    },
  });
  attachCraftLookaheadRenderBridge(scope, worldgenHooks);
  attachOverviewPlantsRenderBridge(scope, worldgenHooks);
  return startRenderWorker(scope, composeLazyRenderWorkerBridges(scope, worldgenHooks));
}
