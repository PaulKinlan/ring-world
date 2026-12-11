import type { WorkerScope } from '@arcward/core';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';

bootstrapSeededWorker(async () => {
  const { bootSimWorker } = await import('./sim-boot.ts');
  bootSimWorker(self as unknown as WorkerScope);
});
