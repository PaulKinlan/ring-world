import type { WorkerScope } from '@arcward/core';
import type { RenderWorker } from '@arcward/render';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';

bootstrapSeededWorker(async () => {
  const [{ absS }, { startRenderWorker }, { linkWorldgen }, { attachWorldMarkingsRenderBridge }] =
    await Promise.all([
      import('@arcward/core'),
      import('@arcward/render'),
      import('../integration/worldgen-link.ts'),
      import('../world-markings/render-bridge.ts'),
    ]);
  let worker: RenderWorker | null = null;
  const scope = self as unknown as WorkerScope;
  const worldgenHooks = linkWorldgen({
    getFocusS: () => (worker?.renderer ? absS(worker.renderer.view) : 0),
  });
  worker = startRenderWorker(scope, attachWorldMarkingsRenderBridge(scope, worldgenHooks));
});
