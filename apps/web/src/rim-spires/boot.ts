// Lazy-loaded main-thread controller for `?flags=rim-spires` (Refs #736).
// Syncs active ring key and `prefers-reduced-motion: reduce` into `RimSpiresPass` cleanly.
import type { RingKey, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { createRimSpiresSender, type RimSpiresSender } from './render-bridge.ts';

export interface RimSpiresController {
  refreshNow(): void;
  stop(): void;
}

export interface AttachRimSpiresOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: RimSpiresSender | null;
  readonly win?: Pick<Window, 'matchMedia'>;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

export function attachRimSpires(
  app: App,
  opts: AttachRimSpiresOptions | null | undefined = {},
): RimSpiresController {
  const safeOpts: AttachRimSpiresOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const win =
    safeOpts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<Window, 'matchMedia'>)
      : undefined);
  const sender: RimSpiresSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createRimSpiresSender(safeOpts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev?.matches);
    try {
      sender?.setReducedMotion(reducedMotion);
    } catch {
      // Isolate render-sender failures.
    }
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
    try {
      sender.send(activeKey, { enabled: true, reducedMotion });
    } catch {
      // Isolate render-sender failures.
    }
  };

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (stopped) return;
      activeKey = safeRingKey(next?.spec);
      pushState();
    });
  } catch {
    unsubRing = undefined;
  }

  if (!activeKey && app?.started) {
    void Promise.resolve(app.started)
      .then((ok) => {
        if (stopped || !ok || !app?.spec) return;
        activeKey = safeRingKey(app.spec);
        pushState();
      })
      .catch(() => {});
  }

  pushState();

  return {
    refreshNow: pushState,
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        unsubRing?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        mql?.removeEventListener?.('change', onMqlChange);
      } catch {
        // Ignore teardown errors.
      }
      try {
        sender?.clear(activeKey || undefined);
      } catch {
        // Ignore teardown errors.
      }
      try {
        sender?.close();
      } catch {
        // Ignore teardown errors.
      }
    },
  };
}
