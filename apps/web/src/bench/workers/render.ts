import type { WorkerScope } from '@arcward/core';
import { bootstrapSeededWorker } from '../../integration/detmath-seed.ts';

bootstrapSeededWorker(async () => {
  const [{ startRenderWorker }, { linkWorldgen }] = await Promise.all([
    import('@arcward/render'),
    import('../../integration/worldgen-link.ts'),
  ]);
  startRenderWorker(self as unknown as WorkerScope, linkWorldgen());
});
