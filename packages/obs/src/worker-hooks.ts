// Uncaught errors and rejected promises in a worker become obs errors, tagged with the
// worker's thread id by the recorder. The hub installs the same hooks on window.
import type { WorkerScope } from '@arcward/core';
import { obs } from './recorder.ts';

type ErrorScope = Pick<WorkerScope, 'addEventListener'>;

/** Call once in each worker entry point, after `initObs`. */
export function installWorkerErrorHooks(
  scope: ErrorScope = globalThis as unknown as ErrorScope,
): void {
  scope.addEventListener('error', (ev: ErrorEvent) => {
    obs.errorFrom(
      ev.error ?? ev.message,
      { line: ev.lineno, col: ev.colno, kind: 'uncaught' },
      ev.filename,
    );
  });
  scope.addEventListener('unhandledrejection', (ev: PromiseRejectionEvent) => {
    obs.errorFrom(ev.reason, { kind: 'unhandledrejection' });
  });
}
