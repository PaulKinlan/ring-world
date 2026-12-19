import type { WorkerScope } from '@arcward/core';
import type { RenderWorker } from '@arcward/render';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';
import { prewarmRenderWorker } from './render-prewarm.ts';
import { attachRenderWorkerStop } from './render-stop.ts';

// The diagnostic page starts this same entry under a different name, with no
// game init, obs port or second speculative adapter request.
if (self.name === 'gpu-trace') {
  self.addEventListener(
    'message',
    (event: MessageEvent<OffscreenCanvas>) => {
      self.postMessage('worker: started');
      void import('../gpu-trace/probe.ts')
        .then(({ traceGpu }) =>
          traceGpu(navigator.gpu, event.data, (line) => self.postMessage(line)),
        )
        .then(
          () => self.postMessage(null),
          () => self.postMessage('worker: probe failed'),
        );
    },
    { once: true },
  );
} else {
  startRenderer();
}

function startRenderer(): void {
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
}
