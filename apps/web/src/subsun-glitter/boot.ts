// Lazy-loaded main-thread controller for `?flags=subsun-glitter` (M3).
// Syncs active ring key and `prefers-reduced-motion: reduce` into `SubsunGlitterPass` cleanly.
import type { RingKey, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import {
  createSubsunGlitterSender,
  type SubsunGlitterConfigInput,
  type SubsunGlitterSender,
  sanitizeSubsunGlitterConfig,
} from './render-bridge.ts';

export const SUBSUN_GLITTER_STATE_EVENT = 'arcward:subsun-glitter-state';

export interface SubsunGlitterController {
  refreshNow(): void;
  setSubsunState(patch: Partial<SubsunGlitterConfigInput>): void;
  stop(): void;
}

export interface AttachSubsunGlitterOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: SubsunGlitterSender | null;
  readonly win?: Pick<Window, 'matchMedia' | 'addEventListener' | 'removeEventListener'>;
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

export function attachSubsunGlitter(
  app: App,
  opts: AttachSubsunGlitterOptions = {},
): SubsunGlitterController {
  const win =
    opts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<
          Window,
          'matchMedia' | 'addEventListener' | 'removeEventListener'
        >)
      : undefined);
  const doc =
    opts.doc ??
    (typeof globalThis.document !== 'undefined'
      ? (globalThis.document as Pick<Document, 'addEventListener' | 'removeEventListener'>)
      : undefined);
  const sender: SubsunGlitterSender | null =
    opts.renderSender ?? (opts.renderPort ? createSubsunGlitterSender(opts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let config: SubsunGlitterConfigInput = { active: true };
  const seenEvents = new WeakSet<Event>();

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
      ...config,
      reducedMotion,
    });
  };

  const onStateEvent = (ev: Event): void => {
    if (stopped || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    const detail = (ev as CustomEvent<Partial<SubsunGlitterConfigInput>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    config = sanitizeSubsunGlitterConfig({ ...config, ...detail });
    if (typeof detail.reducedMotion === 'boolean') {
      reducedMotion = detail.reducedMotion;
    }
    pushState();
  };

  doc?.addEventListener(SUBSUN_GLITTER_STATE_EVENT, onStateEvent, { passive: true });
  win?.addEventListener(SUBSUN_GLITTER_STATE_EVENT, onStateEvent, { passive: true });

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
    setSubsunState(patch) {
      if (stopped || !patch || typeof patch !== 'object') return;
      config = sanitizeSubsunGlitterConfig({ ...config, ...patch });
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
      doc?.removeEventListener(SUBSUN_GLITTER_STATE_EVENT, onStateEvent);
      win?.removeEventListener(SUBSUN_GLITTER_STATE_EVENT, onStateEvent);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}
