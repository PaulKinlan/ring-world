// Lazy-loaded `?flags=starship-docks` runtime controller (Refs #2827):
// Synchronizes `prefers-reduced-motion`, draw distance, and dock eligibility telemetry
// with `StarshipDocksPass` over its dedicated MessagePort without floating DOM clutter.
import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import {
  createStarshipDocksSender,
  STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
  STARSHIP_DOCKS_MAX_DRAW_DIST_M,
  STARSHIP_DOCKS_MIN_DRAW_DIST_M,
  type StarshipDocksSender,
} from './render-bridge.ts';

export interface StarshipDocksController {
  readonly enabled: boolean;
  readonly reducedMotion: boolean;
  readonly drawDistanceM: number;
  setEnabled(enabled: boolean): void;
  setReducedMotion(reduced: boolean): void;
  setDrawDistanceM(distM: number): void;
  stop(): void;
}

export interface AttachStarshipDocksOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: StarshipDocksSender | null;
  readonly win?: Window;
}

export function isSuitableForStarshipDocks(spec: RingSpec | null | undefined): boolean {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
  if (!Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return false;
  const cond = typeof spec.condition === 'string' ? spec.condition.trim().toLowerCase() : '';
  if (cond === 'wrecked') return false;
  return true;
}

export function attachStarshipDocks(
  app: App,
  opts: AttachStarshipDocksOptions = {},
): StarshipDocksController {
  const safeOpts: AttachStarshipDocksOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const win = safeOpts.win ?? globalThis.window;
  const sender: StarshipDocksSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createStarshipDocksSender(safeOpts.renderPort) : null);

  let stopped = false;
  let enabled = true;
  let reducedMotion = false;
  let drawDistanceM = STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M;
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
      obs.event('render.starship_docks.active', {
        ring: key,
        eligible: isSuitableForStarshipDocks(spec),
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
        Math.max(distM, STARSHIP_DOCKS_MIN_DRAW_DIST_M),
        STARSHIP_DOCKS_MAX_DRAW_DIST_M,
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
