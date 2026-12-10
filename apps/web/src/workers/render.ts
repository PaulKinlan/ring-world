import type { WorkerScope } from '@arcward/core';
import type { RenderWorker } from '@arcward/render';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';
import { attachRenderWorkerStop } from './render-stop.ts';

let worker: RenderWorker | null = null;
const scope = self as unknown as WorkerScope;
const renderStop = attachRenderWorkerStop(scope, () => {
  const cur = worker;
  worker = null;
  return cur;
});

bootstrapSeededWorker(async () => {
  if (renderStop.isStopped()) return;
  const { bootRenderWorker } = await import('./render-boot.ts');
  if (renderStop.isStopped()) return;
  worker = bootRenderWorker(scope, () => worker);
});
