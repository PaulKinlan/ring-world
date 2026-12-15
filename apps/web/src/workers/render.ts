import type { WorkerScope } from '@arcward/core';
import type { RenderWorker } from '@arcward/render';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';
import { prewarmRenderWorker } from './render-prewarm.ts';
import { attachRenderWorkerStop } from './render-stop.ts';

let worker: RenderWorker | null = null;
const scope = self as unknown as WorkerScope;
let cancelPrewarm = () => {};
const renderStop = attachRenderWorkerStop(scope, () => {
  cancelPrewarm();
  const cur = worker;
  worker = null;
  return cur;
});

const prewarm = prewarmRenderWorker(scope, () => import('./render-boot.ts'), {
  isStopped: () => renderStop.isStopped(),
});
cancelPrewarm = prewarm.cancel;

bootstrapSeededWorker(async () => {
  if (renderStop.isStopped()) return;
  const { bootRenderWorker } = await prewarm.loadBoot();
  if (renderStop.isStopped()) return;
  worker = bootRenderWorker(scope, () => worker);
});
