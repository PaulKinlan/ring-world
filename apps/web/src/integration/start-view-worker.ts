// One-shot worker handler for `findStartPlace` (#370) so even the winning candidate's
// province water network build never touches the browser main thread.
import type { RingPos, RingSpec } from '@arcward/core';
import { ensureGeneratorForSpec, needsWorldGeneratorLoad } from '@arcward/worldgen';
import { openStartForRing, type StartView } from './start-view-search.ts';

export interface StartViewRequest {
  spec: RingSpec;
  from: RingPos;
}

export type StartViewResponse = { ok: true; view: StartView } | { ok: false; message: string };

/** Sideband request sent to an already-spawned worldgen `gen0` worker (#6371). */
export interface StartViewSidebandRequest extends StartViewRequest {
  readonly __arcwardStartView: true;
  readonly id: number;
}

/** Sideband pre-warm hint sent to `gen0` on frame 0 before `start-view-client.ts` loads (#6618). */
export interface StartViewSidebandWarmRequest {
  readonly __arcwardStartViewWarm: true;
  readonly spec?: RingSpec;
}

export type StartViewSidebandResponse =
  | {
      readonly __arcwardStartViewResult: true;
      readonly id: number;
      readonly ok: true;
      readonly view: StartView;
    }
  | {
      readonly __arcwardStartViewResult: true;
      readonly id: number;
      readonly ok: false;
      readonly message: string;
    };

interface StartViewWorkerScope {
  addEventListener(type: 'message', listener: (ev: MessageEvent<StartViewRequest>) => void): void;
  postMessage(message: StartViewResponse): void;
}

export function startStartViewWorker(
  scope: StartViewWorkerScope = self as unknown as StartViewWorkerScope,
): void {
  let handled = false;
  scope.addEventListener('message', (ev) => {
    if (handled) return;
    handled = true;
    const run = (): void => {
      try {
        const view = openStartForRing(ev.data.spec, ev.data.from);
        scope.postMessage({ ok: true, view });
      } catch (err) {
        scope.postMessage({
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    };
    if (needsWorldGeneratorLoad(ev.data?.spec)) {
      void ensureGeneratorForSpec(ev.data.spec).then(run, (err) => {
        scope.postMessage({
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        });
      });
      return;
    }
    run();
  });
}
