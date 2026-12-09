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

function isSuitableForStarshipDocks(spec: RingSpec | null | undefined): boolean {
  if (!spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return false;
  if (spec.condition === 'wrecked') return false;
  return true;
}

export function attachStarshipDocks(
  app: App,
  opts: AttachStarshipDocksOptions = {},
): StarshipDocksController {
  const win = opts.win ?? globalThis.window;
  const sender: StarshipDocksSender | null =
    opts.renderSender ?? (opts.renderPort ? createStarshipDocksSender(opts.renderPort) : null);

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
    obs.event('render.starship_docks.active', {
      ring: key,
      eligible: isSuitableForStarshipDocks(spec),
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
      unsubRing?.();
      mql?.removeEventListener?.('change', onReducedMotionChange);
      sender?.clear();
      sender?.close();
    },
  };
}
