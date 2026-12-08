import type { WorkerScope } from '@arcward/core';
import { bootstrapSeededWorker } from '../../integration/detmath-seed.ts';

bootstrapSeededWorker(async () => {
  const { startSimWorker } = await import('@arcward/sim');
  startSimWorker(self as unknown as WorkerScope);
});
