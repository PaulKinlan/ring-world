// Lazy-loaded main-thread controller for `?flags=space-tethers` (Refs #736).
// Syncs active ring key, quality draw-distance scaling, cave/underground culling, and
// `prefers-reduced-motion: reduce` into `SpaceTethersPass`.
import type { Quality, RingKey, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { subscribeCraftTelemetry } from '../craft/bridge.ts';
import {
  createSpaceTethersSender,
  SPACE_TETHER_DEFAULT_DRAW_DIST_M,
  type SpaceTethersSender,
} from './render-bridge.ts';

export interface SpaceTethersController {
  refreshNow(): void;
  stop(): void;
}

export interface AttachSpaceTethersOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: SpaceTethersSender | null;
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

function drawDistForQuality(quality: Quality | undefined): number {
  return quality === 'low' ? 12_000 : SPACE_TETHER_DEFAULT_DRAW_DIST_M;
}

export function attachSpaceTethers(
  app: App,
  opts: AttachSpaceTethersOptions = {},
): SpaceTethersController {
  const win =
    opts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<Window, 'matchMedia'>)
      : undefined);
  const sender: SpaceTethersSender | null =
    opts.renderSender ?? (opts.renderPort ? createSpaceTethersSender(opts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let osReducedMotion = false;
  let craftReducedMotion = false;
  let underground = false;
  let drawDistM = drawDistForQuality(app?.quality);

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
      drawDistM,
      intensity: 1,
      underground,
    });
  };

  const unsubQuality = app?.onQualityChange?.((info) => {
    if (stopped) return;
    const nextDist = drawDistForQuality(info.quality);
    if (nextDist !== drawDistM) {
      drawDistM = nextDist;
      pushState();
    }
  });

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
      unsubQuality?.();
      unsubCraft();
      unsubRing?.();
      mql?.removeEventListener?.('change', onMqlChange);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}
