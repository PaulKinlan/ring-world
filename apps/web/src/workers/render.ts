import type { WorkerScope } from '@arcward/core';
import type { RenderWorker } from '@arcward/render';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';

bootstrapSeededWorker(async () => {
  const [
    { absS },
    { startRenderWorker },
    { attachCraftLookaheadRenderBridge },
    { linkWorldgen },
    { attachCavesLightingRenderBridge },
    { attachModelsRenderBridge },
    { attachOverviewPlantsRenderBridge },
    { attachSystemSpaceRenderBridge },
    { attachTransitRideRenderBridge },
    { attachWorldMarkingsRenderBridge },
  ] = await Promise.all([
    import('@arcward/core'),
    import('@arcward/render'),
    import('../craft/lookahead.ts'),
    import('../integration/worldgen-link.ts'),
    import('../caves-lighting/render-bridge.ts'),
    import('../models/render-bridge.ts'),
    import('../overview-plants/tinter.ts'),
    import('../system-space/render-bridge.ts'),
    import('../transit/render-bridge.ts'),
    import('../world-markings/render-bridge.ts'),
  ]);
  let worker: RenderWorker | null = null;
  const scope = self as unknown as WorkerScope;
  const worldgenHooks = linkWorldgen({
    getFocusS: () => (worker?.renderer ? absS(worker.renderer.view) : 0),
  });
  attachCraftLookaheadRenderBridge(scope, worldgenHooks);
  attachOverviewPlantsRenderBridge(scope, worldgenHooks);
  const withTransit = attachTransitRideRenderBridge(scope, worldgenHooks);
  const withCavesLighting = attachCavesLightingRenderBridge(scope, withTransit);
  const withSystemSpace = attachSystemSpaceRenderBridge(scope, withCavesLighting);
  const withWorldMarkings = attachWorldMarkingsRenderBridge(scope, withSystemSpace);
  worker = startRenderWorker(scope, attachModelsRenderBridge(scope, withWorldMarkings));
});
