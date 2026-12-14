import type { WorkerScope } from '@arcward/core';

export interface StoppableRenderWorker {
  stop(): void;
  stopAsync?(): Promise<void>;
}

interface RenderStopScope extends WorkerScope {
  removeEventListener?(type: 'message', listener: (ev: MessageEvent<unknown>) => void): void;
  close?(): void;
}

interface AckPort {
  postMessage?(message: unknown): void;
  close?(): void;
}

export interface RenderStopHandle {
  isStopped(): boolean;
  detach(): void;
}

function ackAndClose(port: unknown, scope: RenderStopScope): void {
  const ack = port as AckPort | null | undefined;
  try {
    ack?.postMessage?.(true);
  } catch {
    // Ignore postMessage errors if the ack port was already closed or detached.
  }
  try {
    ack?.close?.();
  } catch {
    // Ignore close errors on the ack port.
  }
  try {
    scope.close?.();
  } catch {
    // Ignore close errors in non-worker test scopes.
  }
}

/**
 * Registers an early message listener on the render worker scope that handles internal
 * `__arcwardRenderStop` shutdown requests so `worker.stop()` -> `renderer.destroy()`
 * releases WebGPU `GPUDevice` and `OffscreenCanvas` state cleanly before closing.
 */
export function attachRenderWorkerStop(
  scope: RenderStopScope,
  consumeWorker: () => StoppableRenderWorker | null | undefined,
): RenderStopHandle {
  let stopRequested = false;

  const onStopMessage = (ev: MessageEvent<unknown>): void => {
    const data = ev.data as { __arcwardRenderStop?: unknown; port?: unknown } | null;
    if (data?.__arcwardRenderStop !== true) return;
    ev.stopImmediatePropagation?.();
    if (stopRequested) return;
    stopRequested = true;
    scope.removeEventListener?.('message', onStopMessage);
    let worker: StoppableRenderWorker | null | undefined;
    try {
      worker = consumeWorker();
      if (worker && typeof worker.stopAsync === 'function') {
        void Promise.resolve(worker.stopAsync())
          .catch(() => {
            // Ignore secondary teardown errors during render worker shutdown.
          })
          .finally(() => {
            ackAndClose(data.port, scope);
          });
        return;
      }
      worker?.stop();
    } catch {
      // Ignore secondary teardown errors during render worker shutdown.
    }
    ackAndClose(data.port, scope);
  };

  scope.addEventListener('message', onStopMessage);
  return {
    isStopped: () => stopRequested,
    detach: () => scope.removeEventListener?.('message', onStopMessage),
  };
}
