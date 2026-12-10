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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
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
  const safeOpts: AttachSubsunGlitterOptions = isPlainRecord(opts)
    ? (opts as AttachSubsunGlitterOptions)
    : {};
  const win =
    safeOpts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<
          Window,
          'matchMedia' | 'addEventListener' | 'removeEventListener'
        >)
      : undefined);
  const doc =
    safeOpts.doc ??
    (typeof globalThis.document !== 'undefined'
      ? (globalThis.document as Pick<Document, 'addEventListener' | 'removeEventListener'>)
      : undefined);
  const sender: SubsunGlitterSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createSubsunGlitterSender(safeOpts.renderPort) : null);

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
    if (!isPlainRecord(detail)) return;
    config = sanitizeSubsunGlitterConfig({ ...config, ...detail });
    const rawReduced = ownProp(detail, 'reducedMotion');
    if (typeof rawReduced === 'boolean') {
      reducedMotion = rawReduced;
    }
    pushState();
  };

  try {
    doc?.addEventListener(SUBSUN_GLITTER_STATE_EVENT, onStateEvent, { passive: true });
    win?.addEventListener(SUBSUN_GLITTER_STATE_EVENT, onStateEvent, { passive: true });
  } catch {
    // Ignore listener attachment errors on stub targets.
  }

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (stopped || !next) return;
      activeKey = safeRingKey(next.spec);
      pushState();
    });
  } catch {
    unsubRing = undefined;
  }

  if (!activeKey && app?.started) {
    void Promise.resolve(app.started)
      .then((ok) => {
        if (stopped || !ok || !app.spec) return;
        activeKey = safeRingKey(app.spec);
        pushState();
      })
      .catch(() => {
        // Ignore app startup rejections cleanly.
      });
  }

  pushState();

  return {
    refreshNow: pushState,
    setSubsunState(patch) {
      if (stopped || !isPlainRecord(patch)) return;
      config = sanitizeSubsunGlitterConfig({ ...config, ...patch });
      const rawReduced = ownProp(patch, 'reducedMotion');
      if (typeof rawReduced === 'boolean') {
        reducedMotion = rawReduced;
      }
      pushState();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        unsubRing?.();
      } catch {
        // Ignore ring teardown errors.
      }
      try {
        mql?.removeEventListener?.('change', onMqlChange);
      } catch {
        // Ignore media-query teardown errors.
      }
      try {
        doc?.removeEventListener(SUBSUN_GLITTER_STATE_EVENT, onStateEvent);
        win?.removeEventListener(SUBSUN_GLITTER_STATE_EVENT, onStateEvent);
      } catch {
        // Ignore listener teardown errors.
      }
      try {
        sender?.clear(activeKey || undefined);
      } catch {
        // Ignore sender teardown errors.
      }
      try {
        sender?.close();
      } catch {
        // Ignore sender close errors.
      }
    },
  };
}
