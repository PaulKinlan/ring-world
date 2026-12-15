// Sideband `findStartPlace` handler hosted on `worldgen` `gen0` (#6371, #6618).
// Intercepts `{ __arcwardStartViewWarm: true, spec? }` and `{ __arcwardStartView: true, id, spec, from }`
// before the `@arcward/worldgen` worker protocol sees them, and dynamically loads `start-view-search.ts`
// only when pre-warmed or invoked on `gen0` so `worldgen-boot` stays compact and `gen1..gen3` stay idle.
import type { WorkerScope } from '@arcward/core';
import { ensureGeneratorForSpec, needsWorldGeneratorLoad } from '@arcward/worldgen';
import type {
  StartViewSidebandRequest,
  StartViewSidebandResponse,
  StartViewSidebandWarmRequest,
} from '../integration/start-view-worker.ts';

type StartViewSearchModule = typeof import('../integration/start-view-search.ts');

interface SidebandMessageEvent {
  readonly data: unknown;
  stopImmediatePropagation?(): void;
}

/** True when `data` is a start-view sideband request meant for `gen0`. */
function isStartViewSidebandRequest(data: unknown): data is StartViewSidebandRequest {
  if (!data || typeof data !== 'object') return false;
  const candidate = data as Partial<StartViewSidebandRequest>;
  return candidate.__arcwardStartView === true && typeof candidate.id === 'number';
}

/** True when `data` is a frame-0 pre-warm hint for `gen0`'s start-view search module (#6618). */
function isStartViewSidebandWarmRequest(data: unknown): data is StartViewSidebandWarmRequest {
  if (!data || typeof data !== 'object') return false;
  return (data as Partial<StartViewSidebandWarmRequest>).__arcwardStartViewWarm === true;
}

function dispatchInner(
  listener: EventListenerOrEventListenerObject,
  ev: SidebandMessageEvent,
): void {
  if (typeof listener === 'function') {
    listener(ev as MessageEvent);
  } else {
    listener.handleEvent(ev as MessageEvent);
  }
}

/**
 * Wraps a worldgen worker scope to answer `__arcwardStartView` sideband requests without
 * altering the `@arcward/core` worker protocol or leaking sideband messages into `worldgen`.
 */
export function withStartViewSidebandScope<T extends { stop(): void }>(
  scope: WorkerScope,
  startWorker: (wrappedScope: WorkerScope) => T,
): T {
  const innerListeners = new Set<EventListenerOrEventListenerObject>();
  let stopped = false;
  let searchModPromise: Promise<StartViewSearchModule> | null = null;

  const loadSearchMod = (): Promise<StartViewSearchModule> => {
    if (!searchModPromise) {
      searchModPromise = import('../integration/start-view-search.ts').catch((err) => {
        searchModPromise = null;
        throw err;
      });
    }
    return searchModPromise;
  };

  const postSideband = (msg: StartViewSidebandResponse): void => {
    if (stopped) return;
    try {
      scope.postMessage?.(msg);
    } catch {
      // Worker scope may already be closing.
    }
  };

  const runSidebandSearch = async (req: StartViewSidebandRequest): Promise<void> => {
    if (!req.spec || !req.from) {
      postSideband({
        __arcwardStartViewResult: true,
        id: req.id,
        ok: false,
        message: 'Invalid start-view sideband request',
      });
      return;
    }
    try {
      const genPromise = needsWorldGeneratorLoad(req.spec)
        ? ensureGeneratorForSpec(req.spec)
        : undefined;
      const [{ openStartForRing }] = await Promise.all([loadSearchMod(), genPromise]);
      if (stopped) return;
      const view = openStartForRing(req.spec, req.from);
      postSideband({
        __arcwardStartViewResult: true,
        id: req.id,
        ok: true,
        view,
      });
    } catch (err) {
      postSideband({
        __arcwardStartViewResult: true,
        id: req.id,
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const onScopeMessage = (rawEv: Event): void => {
    const ev = rawEv as unknown as SidebandMessageEvent;
    if (stopped || !ev) return;
    if (isStartViewSidebandWarmRequest(ev.data)) {
      ev.stopImmediatePropagation?.();
      void loadSearchMod().catch(() => {});
      if (ev.data.spec && needsWorldGeneratorLoad(ev.data.spec)) {
        void ensureGeneratorForSpec(ev.data.spec).catch(() => {});
      }
      return;
    }
    if (isStartViewSidebandRequest(ev.data)) {
      ev.stopImmediatePropagation?.();
      void runSidebandSearch(ev.data);
      return;
    }
    for (const listener of [...innerListeners]) {
      dispatchInner(listener, ev);
    }
  };

  scope.addEventListener('message', onScopeMessage);

  const scopeExt = scope as WorkerScope & {
    start?: () => void;
    removeEventListener?: (t: string, l: EventListenerOrEventListenerObject) => void;
  };

  const wrappedScope = {
    postMessage: scope.postMessage?.bind(scope),
    start: scopeExt.start?.bind(scope),
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === 'message') {
        innerListeners.add(listener);
        return;
      }
      (scope.addEventListener as (t: string, l: EventListenerOrEventListenerObject) => void)(
        type,
        listener,
      );
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === 'message') {
        innerListeners.delete(listener);
        return;
      }
      scopeExt.removeEventListener?.(type, listener);
    },
  } as unknown as WorkerScope;

  const baseHandle = startWorker(wrappedScope);
  const origStop = baseHandle.stop.bind(baseHandle);
  return Object.assign(baseHandle, {
    stop() {
      if (!stopped) {
        stopped = true;
        searchModPromise = null;
        try {
          scopeExt.removeEventListener?.('message', onScopeMessage);
        } catch {
          // Ignore scope listener teardown errors.
        }
        innerListeners.clear();
      }
      origStop();
    },
  });
}
