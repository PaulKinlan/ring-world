// Lazy-loaded `?flags=sky-riders` runtime controller (Refs #2786):
// Synchronizes `prefers-reduced-motion`, draw distance, and ring-habitability telemetry
// with `SkyRidersPass` over its dedicated MessagePort without adding any floating HUD clutter.
import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import {
  createSkyRidersSender,
  SKY_RIDERS_DEFAULT_DRAW_DIST_M,
  SKY_RIDERS_MAX_DRAW_DIST_M,
  SKY_RIDERS_MIN_DRAW_DIST_M,
  type SkyRidersSender,
} from './render-bridge.ts';

export interface SkyRidersController {
  readonly enabled: boolean;
  readonly reducedMotion: boolean;
  readonly drawDistanceM: number;
  setEnabled(enabled: boolean): void;
  setReducedMotion(reduced: boolean): void;
  setDrawDistanceM(distM: number): void;
  stop(): void;
}

export interface AttachSkyRidersOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: SkyRidersSender | null;
  readonly win?: Window;
}

export function isHabitableForSkyRiders(spec: RingSpec | null | undefined): boolean {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
  if (!Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return false;
  const density = spec.atmosphere?.density;
  if (typeof density !== 'number' || !Number.isFinite(density) || density <= 0.05) {
    return false;
  }
  const cond = typeof spec.condition === 'string' ? spec.condition.trim().toLowerCase() : '';
  if (cond === 'wrecked') return false;
  return true;
}

export function attachSkyRiders(app: App, opts: AttachSkyRidersOptions = {}): SkyRidersController {
  const safeOpts: AttachSkyRidersOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const win = safeOpts.win ?? globalThis.window;
  const sender: SkyRidersSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createSkyRidersSender(safeOpts.renderPort) : null);

  let stopped = false;
  let enabled = true;
  let reducedMotion = false;
  let drawDistanceM = SKY_RIDERS_DEFAULT_DRAW_DIST_M;
  let mql: MediaQueryList | null = null;
  let unsubRing: (() => void) | undefined;

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
    } catch {
      mql = null;
    }
  }

  const pushConfig = (): void => {
    if (stopped) return;
    try {
      sender?.setConfig({ enabled, reducedMotion, drawDistanceM });
    } catch {
      // Isolate sender failures.
    }
  };

  const onReducedMotionChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev?.matches);
    try {
      sender?.setReducedMotion(reducedMotion);
    } catch {
      // Isolate sender failures.
    }
  };
  try {
    mql?.addEventListener?.('change', onReducedMotionChange);
  } catch {
    // Isolate listener failures.
  }

  const onRing = (spec: RingSpec): void => {
    if (stopped) return;
    pushConfig();
    let key = '';
    try {
      key = ringKey(spec);
    } catch {
      key = '';
    }
    try {
      obs.event('render.sky_riders.active', {
        ring: key,
        habitable: isHabitableForSkyRiders(spec),
        reducedMotion,
      });
    } catch {
      // Isolate telemetry failures.
    }
  };

  if (app?.spec) {
    onRing(app.spec);
  } else {
    pushConfig();
  }

  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (!stopped && next?.spec) onRing(next.spec);
    });
  } catch {
    unsubRing = undefined;
  }

  return {
    get enabled() {
      return enabled;
    },
    get reducedMotion() {
      return reducedMotion;
    },
    get drawDistanceM() {
      return drawDistanceM;
    },
    setEnabled(next: boolean) {
      if (stopped) return;
      const clean = Boolean(next);
      if (enabled === clean) return;
      enabled = clean;
      pushConfig();
    },
    setReducedMotion(next: boolean) {
      if (stopped) return;
      const clean = Boolean(next);
      if (reducedMotion === clean) return;
      reducedMotion = clean;
      try {
        sender?.setReducedMotion(reducedMotion);
      } catch {
        // Isolate sender failures.
      }
    },
    setDrawDistanceM(distM: number) {
      if (stopped || typeof distM !== 'number' || !Number.isFinite(distM)) return;
      const clamped = Math.min(
        Math.max(distM, SKY_RIDERS_MIN_DRAW_DIST_M),
        SKY_RIDERS_MAX_DRAW_DIST_M,
      );
      if (drawDistanceM === clamped) return;
      drawDistanceM = clamped;
      pushConfig();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const cleanup of [
        () => unsubRing?.(),
        () => mql?.removeEventListener?.('change', onReducedMotionChange),
        () => sender?.clear(),
        () => sender?.close(),
      ]) {
        try {
          cleanup();
        } catch {
          // Isolate teardown failures.
        }
      }
      unsubRing = undefined;
    },
  };
}
