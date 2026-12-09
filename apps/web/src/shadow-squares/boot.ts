// Lazy-loaded main-thread controller for `?flags=shadow-squares` (Refs #736, #2831).
// Syncs active ring key, underground craft state, and `prefers-reduced-motion: reduce`.
import type { RingKey, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { subscribeCraftTelemetry } from '../craft/bridge.ts';
import { createShadowSquaresSender, type ShadowSquaresSender } from './render-bridge.ts';

export interface ShadowSquaresController {
  refreshNow(): void;
  stop(): void;
}

export interface AttachShadowSquaresOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: ShadowSquaresSender | null;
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

export function attachShadowSquares(
  app: App,
  opts: AttachShadowSquaresOptions = {},
): ShadowSquaresController {
  const win =
    opts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<Window, 'matchMedia'>)
      : undefined);
  const sender: ShadowSquaresSender | null =
    opts.renderSender ?? (opts.renderPort ? createShadowSquaresSender(opts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let osReducedMotion = false;
  let craftReducedMotion = false;
  let underground = false;

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    osReducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(osReducedMotion || craftReducedMotion);
  };

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      osReducedMotion = Boolean(mql.matches);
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
      enabled: true,
      reducedMotion: osReducedMotion || craftReducedMotion,
      intensity: 1,
      wireGlintGain: 1,
      twilightGain: 1,
      underground,
    });
  };

  const unsubCraft = subscribeCraftTelemetry(app, (craft) => {
    if (stopped) return;
    const nextUnderground = craft.altAglM < -25;
    const nextReduced = Boolean(craft.reducedMotion);
    if (nextUnderground !== underground || nextReduced !== craftReducedMotion) {
      underground = nextUnderground;
      craftReducedMotion = nextReduced;
      pushState();
    }
  });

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
      unsubCraft();
      unsubRing?.();
      mql?.removeEventListener?.('change', onMqlChange);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}
