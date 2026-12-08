// Shared by the stand-in workers: obs set-up for one worker thread.
import type { ThreadId, WorkerScope } from '@arcward/core';
import { initObs, installWorkerErrorHooks } from '@arcward/obs';
import type { PortLike } from '@arcward/transport';

export function startWorkerObs(scope: WorkerScope, thread: ThreadId, port: MessagePort): void {
  initObs({ thread, port, dev: import.meta.env.DEV });
  installWorkerErrorHooks(scope);
}

export function asPort(scope: WorkerScope): PortLike {
  return scope as unknown as PortLike;
}
