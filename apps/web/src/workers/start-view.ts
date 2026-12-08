import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';

bootstrapSeededWorker(async () => {
  const { startStartViewWorker } = await import('../integration/start-view-worker.ts');
  startStartViewWorker();
});
