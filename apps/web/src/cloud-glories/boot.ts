// Lazy-loaded main-thread controller for `?flags=cloud-glories` (Refs #2219).
// Syncs active ring key and `prefers-reduced-motion: reduce` into `CloudGloriesPass` cleanly.
import type { RingKey, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import {
  type CloudGloriesConfigInput,
  type CloudGloriesSender,
  createCloudGloriesSender,
  sanitizeCloudGloriesConfig,
} from './render-bridge.ts';

export const CLOUD_GLORIES_STATE_EVENT = 'arcward:cloud-glories-state';

export interface CloudGloriesController {
  refreshNow(): void;
  setGloriesState(patch: Partial<CloudGloriesConfigInput>): void;
  stop(): void;
}

export interface AttachCloudGloriesOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: CloudGloriesSender | null;
  readonly win?: Pick<Window, 'matchMedia'>;
  readonly doc?: Pick<Document, 'addEventListener' | 'removeEventListener'>;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey {
  if (!spec || typeof spec !== 'object') return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

export function attachCloudGlories(
  app: App,
  opts: AttachCloudGloriesOptions = {},
): CloudGloriesController {
  const win =
    opts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<Window, 'matchMedia'>)
      : undefined);
  const doc =
    opts.doc ??
    (typeof globalThis.document !== 'undefined'
      ? (globalThis.document as Pick<Document, 'addEventListener' | 'removeEventListener'>)
      : undefined);
  const sender: CloudGloriesSender | null =
    opts.renderSender ?? (opts.renderPort ? createCloudGloriesSender(opts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let gloriesConfig: CloudGloriesConfigInput = { active: true };

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(reducedMotion);
  };

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
      mql.addEventListener?.('change', onMqlChange);
    } catch {
      mql = null;
    }
  }

  const pushState = (): void => {
    if (stopped || !sender) return;
    if (!activeKey && app?.spec) {
      activeKey = safeRingKey(app.spec);
    }
    if (!activeKey) return;
    sender.send(activeKey, {
      ...gloriesConfig,
      reducedMotion,
    });
  };

  const onGloriesStateEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<CloudGloriesConfigInput>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    gloriesConfig = sanitizeCloudGloriesConfig({ ...gloriesConfig, ...detail });
    if (typeof detail.reducedMotion === 'boolean') {
      reducedMotion = detail.reducedMotion;
    }
    pushState();
  };

  doc?.addEventListener(CLOUD_GLORIES_STATE_EVENT, onGloriesStateEvent, { passive: true });

  const unsubRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    activeKey = safeRingKey(next.spec);
    pushState();
  });

  if (!activeKey && app?.started) {
    void app.started.then((ok) => {
      if (stopped || !ok || !app.spec) return;
      activeKey = safeRingKey(app.spec);
      pushState();
    });
  }

  pushState();

  return {
    refreshNow: pushState,
    setGloriesState(patch) {
      if (stopped || !patch || typeof patch !== 'object') return;
      gloriesConfig = sanitizeCloudGloriesConfig({ ...gloriesConfig, ...patch });
      if (typeof patch.reducedMotion === 'boolean') {
        reducedMotion = patch.reducedMotion;
      }
      pushState();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      unsubRing?.();
      mql?.removeEventListener?.('change', onMqlChange);
      doc?.removeEventListener(CLOUD_GLORIES_STATE_EVENT, onGloriesStateEvent);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}
