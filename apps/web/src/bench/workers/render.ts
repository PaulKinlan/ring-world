import type { WorkerScope } from '@arcward/core';
import { bootstrapSeededWorker } from '../../integration/detmath-seed.ts';

bootstrapSeededWorker(async () => {
  const { bootBenchRenderWorker } = await import('./render-boot.ts');
  bootBenchRenderWorker(self as unknown as WorkerScope);
});
