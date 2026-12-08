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

/** The worker's frame callback: requestAnimationFrame where the worker has it. */
export function nextFrame(scope: WorkerScope, fn: (t: number) => void): void {
  if (scope.requestAnimationFrame) scope.requestAnimationFrame(fn);
  else setTimeout(() => fn(performance.now()), 16);
}
