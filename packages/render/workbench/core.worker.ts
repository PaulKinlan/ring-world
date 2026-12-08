// The workbench's render worker: the real one (startRenderWorker), plus two workbench-only
// messages that the game never sends: `wb:loseDevice` destroys the GPU device to test
// recovery, and `wb:stats` replies come back once a second.
import type { WorkerScope } from '@arcward/core';
import { startRenderWorker } from '../src/worker.ts';

const scope = self as unknown as WorkerScope;
const rw = startRenderWorker(scope);

scope.addEventListener('message', (ev: MessageEvent) => {
  const m = ev.data as { type?: string } | null;
  if (m?.type === 'wb:loseDevice') rw.renderer?.device?.destroy();
});

setInterval(() => {
  const r = rw.renderer;
  if (!r) return;
  scope.postMessage({
    type: 'wb:stats',
    frames: r.stats.frames,
    recoveries: r.stats.recoveries,
    rebases: r.stats.rebases,
    passes: r.stats.passes,
    lastCpuMs: r.stats.lastCpuMs,
    hasDevice: r.device !== null,
  });
}, 1000);
