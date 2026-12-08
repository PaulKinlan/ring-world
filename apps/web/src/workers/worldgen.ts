import type { WorkerScope } from '@arcward/core';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';

bootstrapSeededWorker(async () => {
  const { startWorldgenWorker } = await import('@arcward/worldgen');
  startWorldgenWorker(self as unknown as WorkerScope);
});
