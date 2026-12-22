// Static-import sim worker bootstrap loaded dynamically by `workers/sim.ts` after
// `bootstrapSeededWorker` installs pre-compiled `@arcward/detmath` Wasm modules (#342, #4765).
// Using a named static import here lets the bundler tree-shake `@arcward/sim`'s barrel down
// to `startSimWorker` instead of bundling main-thread-only sim subsystems into the worker.
import type { WorkerScope } from '@arcward/core';
import { type SimWorkerHandle, startSimWorker } from '@arcward/sim';

export function bootSimWorker(scope: WorkerScope): SimWorkerHandle {
  const handle = startSimWorker(scope);
  scope?.addEventListener?.('message', (ev: MessageEvent<unknown>) => {
    const data = ev?.data as Record<string, unknown> | null | undefined;
    if (
      data &&
      Object.hasOwn(data, '__arcwardWingPort') &&
      data.__arcwardWingPort === true &&
      data.port instanceof MessagePort
    ) {
      const port = data.port;
      // Load inspection only on first request, not on default models boot.
      port.onmessage = ({ data: epoch }: MessageEvent<number>) => {
        port.onmessage = null;
        void import('../models/wing-sim.ts')
          .then(({ serveWing }) => {
            serveWing(port, () => handle.world, epoch);
          })
          .catch(() => port.close());
      };
      return;
    }
    if (
      data &&
      Object.hasOwn(data, '__arcwardSimLandmarkPort') &&
      data.port instanceof MessagePort
    ) {
      const port = data.port;
      void import('../arch-flight/sim-landmarks.ts')
        .then(({ attachSimLandmarks }) => attachSimLandmarks(port))
        .catch(() => port.close());
      return;
    }
    if (
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      !Object.hasOwn(data, '__arcwardPumpBasinSimPort') ||
      data.__arcwardPumpBasinSimPort !== true ||
      !Object.hasOwn(data, 'port')
    ) {
      return;
    }
    const port = data.port as MessagePort | undefined;
    if (!port || typeof port.addEventListener !== 'function') return;
    void import('../pump-basin/sim-worker-bridge.ts').then(({ attachPumpBasinSimPort }) => {
      attachPumpBasinSimPort(port, () => handle.world);
    });
  });
  return handle;
}
