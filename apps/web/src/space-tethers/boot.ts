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
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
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
  opts: AttachSpaceTethersOptions | null | undefined = {},
): SpaceTethersController {
  const safeOpts: AttachSpaceTethersOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const win =
    safeOpts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<Window, 'matchMedia'>)
      : undefined);
  const sender: SpaceTethersSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createSpaceTethersSender(safeOpts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let osReducedMotion = false;
  let craftReducedMotion = false;
  let underground = false;
  let drawDistM = drawDistForQuality(app?.quality);

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    osReducedMotion = Boolean(ev?.matches);
    try {
      sender?.setReducedMotion(osReducedMotion || craftReducedMotion);
    } catch {
      // Isolate render-sender failures.
    }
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
    try {
      sender.send(activeKey, {
        enabled: true,
        reducedMotion: osReducedMotion || craftReducedMotion,
        drawDistM,
        intensity: 1,
        underground,
      });
    } catch {
      // Isolate render-sender failures.
    }
  };

  let unsubQuality: (() => void) | undefined;
  try {
    unsubQuality = app?.onQualityChange?.((info) => {
      if (stopped) return;
      const nextDist = drawDistForQuality(info?.quality);
      if (nextDist !== drawDistM) {
        drawDistM = nextDist;
        pushState();
      }
    });
  } catch {
    unsubQuality = undefined;
  }

  let unsubCraft: (() => void) | undefined;
  try {
    unsubCraft = subscribeCraftTelemetry(app, (craft) => {
      if (stopped || !craft || typeof craft !== 'object') return;
      const nextUnderground = Number.isFinite(craft.altAglM) && craft.altAglM < -25;
      const nextReduced = Boolean(craft.reducedMotion);
      if (nextUnderground !== underground || nextReduced !== craftReducedMotion) {
        underground = nextUnderground;
        craftReducedMotion = nextReduced;
        pushState();
      }
    });
  } catch {
    unsubCraft = undefined;
  }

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
        unsubQuality?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        unsubCraft?.();
      } catch {
        // Ignore teardown errors.
      }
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
