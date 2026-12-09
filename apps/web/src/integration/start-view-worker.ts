// One-shot worker handler for `findStartPlace` (#370) so even the winning candidate's
// province water network build never touches the browser main thread.
import type { RingPos, RingSpec } from '@arcward/core';
import { openStartForRing, type StartView } from './start-view-search.ts';

export interface StartViewRequest {
  spec: RingSpec;
  from: RingPos;
}

export type StartViewResponse = { ok: true; view: StartView } | { ok: false; message: string };

interface StartViewWorkerScope {
  addEventListener(type: 'message', listener: (ev: MessageEvent<StartViewRequest>) => void): void;
  postMessage(message: StartViewResponse): void;
}

export function startStartViewWorker(
  scope: StartViewWorkerScope = self as unknown as StartViewWorkerScope,
): void {
  if (!scope || typeof scope.addEventListener !== 'function') return;
  let handled = false;
  scope.addEventListener('message', (ev) => {
    if (handled) return;
    handled = true;
    try {
      const data = ev?.data;
      if (!data?.spec || !data?.from) {
        throw new Error('Invalid start-view request');
      }
      const view = openStartForRing(data.spec, data.from);
      scope.postMessage({ ok: true, view });
    } catch (err) {
      scope.postMessage({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
