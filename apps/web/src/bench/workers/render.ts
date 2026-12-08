import type { WorkerScope } from '@arcward/core';
import type { RenderWorker } from '@arcward/render';
import { bootstrapSeededWorker } from '../../integration/detmath-seed.ts';

bootstrapSeededWorker(async () => {
  const [{ absS }, { startRenderWorker }, { linkWorldgen }] = await Promise.all([
    import('@arcward/core'),
    import('@arcward/render'),
    import('../../integration/worldgen-link.ts'),
  ]);
  let worker: RenderWorker | null = null;
  worker = startRenderWorker(
    self as unknown as WorkerScope,
    linkWorldgen({ getFocusS: () => (worker?.renderer ? absS(worker.renderer.view) : 0) }),
  );
});
