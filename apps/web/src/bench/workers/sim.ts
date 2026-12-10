import type { WorkerScope } from '@arcward/core';
import { bootstrapSeededWorker } from '../../integration/detmath-seed.ts';

bootstrapSeededWorker(async () => {
  const { bootBenchSimWorker } = await import('./sim-boot.ts');
  bootBenchSimWorker(self as unknown as WorkerScope);
});
