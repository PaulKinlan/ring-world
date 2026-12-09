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

function isHabitableForSkyRiders(spec: RingSpec | null | undefined): boolean {
  if (!spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return false;
  const density = spec.atmosphere?.density;
  if (typeof density !== 'number' || !Number.isFinite(density) || density <= 0.05) {
    return false;
  }
  if (spec.condition === 'wrecked') return false;
  return true;
}

export function attachSkyRiders(app: App, opts: AttachSkyRidersOptions = {}): SkyRidersController {
  const win = opts.win ?? globalThis.window;
  const sender: SkyRidersSender | null =
    opts.renderSender ?? (opts.renderPort ? createSkyRidersSender(opts.renderPort) : null);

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
    sender?.setConfig({ enabled, reducedMotion, drawDistanceM });
  };

  const onReducedMotionChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(reducedMotion);
  };
  mql?.addEventListener?.('change', onReducedMotionChange);

  const onRing = (spec: RingSpec): void => {
    if (stopped) return;
    pushConfig();
    let key = '';
    try {
      key = ringKey(spec);
    } catch {
      key = '';
    }
    obs.event('render.sky_riders.active', {
      ring: key,
      habitable: isHabitableForSkyRiders(spec),
      reducedMotion,
    });
  };

  if (app.spec) {
    onRing(app.spec);
  } else {
    pushConfig();
  }

  unsubRing = app.onRingChange?.((next) => {
    if (!stopped && next?.spec) onRing(next.spec);
  });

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
      sender?.setReducedMotion(reducedMotion);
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
      unsubRing?.();
      mql?.removeEventListener?.('change', onReducedMotionChange);
      sender?.clear();
      sender?.close();
    },
  };
}
