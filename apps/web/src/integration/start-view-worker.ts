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
  if (
    !scope ||
    typeof scope !== 'object' ||
    typeof scope.addEventListener !== 'function' ||
    typeof scope.postMessage !== 'function'
  ) {
    return;
  }
  const safePost = (msg: StartViewResponse) => {
    try {
      scope.postMessage(msg);
    } catch {
      // Ignore posting into a closed or terminated worker scope.
    }
  };
  let handled = false;
  scope.addEventListener('message', (ev) => {
    if (handled) return;
    handled = true;
    try {
      const data = ev?.data as unknown;
      if (
        !data ||
        typeof data !== 'object' ||
        Array.isArray(data) ||
        !Object.hasOwn(data, 'spec') ||
        !Object.hasOwn(data, 'from')
      ) {
        safePost({ ok: false, message: 'Invalid start-view request' });
        return;
      }
      const req = data as StartViewRequest;
      const view = openStartForRing(req.spec, req.from);
      safePost({ ok: true, view });
    } catch (err) {
      safePost({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
