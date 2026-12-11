import type { WorkerScope } from '@arcward/core';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';

bootstrapSeededWorker(async () => {
  const { startWorldgenWorker } = await import('./worldgen-boot.ts');
  startWorldgenWorker(self as unknown as WorkerScope);
});
