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
  if (!spec || typeof spec !== 'object') return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

export function attachRimSpires(app: App, opts: AttachRimSpiresOptions = {}): RimSpiresController {
  const win =
    opts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<Window, 'matchMedia'>)
      : undefined);
  const sender: RimSpiresSender | null =
    opts.renderSender ?? (opts.renderPort ? createRimSpiresSender(opts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;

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
    sender.send(activeKey, { enabled: true, reducedMotion });
  };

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
    stop() {
      if (stopped) return;
      stopped = true;
      unsubRing?.();
      mql?.removeEventListener?.('change', onMqlChange);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}
