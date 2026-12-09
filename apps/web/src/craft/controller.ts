// Lazy controller for `?flags=craft` (#331): synchronizes reduced-motion preference,
// exits debug fly mode automatically when equipping a craft tier, and streams sim
// `'craft'` telemetry to `@arcward/ui` via `bridge.ts`.
import { type CraftTier, PROTOCOL_VERSION } from '@arcward/core';
import type { App } from '../app.ts';
import { clearCraftTelemetry, publishCraftTelemetry, resetCraftRenderState } from './bridge.ts';

export interface CraftController {
  setCraftTier(tier: CraftTier): void;
  setCraftReducedMotion(reducedMotion: boolean): void;
  stop(): void;
}

function isValidCraftTier(tier: unknown): tier is CraftTier {
  return tier === 'none' || tier === 'suit' || tier === 'flycycle' || tier === 'ship';
}

/** Creates and connects the `?flags=craft` runtime controller for `app`. */
export function createCraftController(app: App): CraftController {
  let stopped = false;
  let lastSimMode: 'walk' | 'fly' = 'walk';
  let lastActiveCraft = false;
  const stops: Array<() => void> = [];

  const offView = app.sim?.on('view', (m) => {
    if (!stopped && (m.mode === 'walk' || m.mode === 'fly')) lastSimMode = m.mode;
  });
  if (offView) stops.push(offView);

  const offRing = app.onRingChange?.((next) => {
    if (stopped) return;
    lastSimMode = next?.mode === 'fly' ? 'fly' : 'walk';
    if (lastActiveCraft) {
      lastActiveCraft = false;
      resetCraftRenderState(app);
    } else {
      clearCraftTelemetry(app);
    }
  });
  if (offRing) stops.push(offRing);

  const offCraft = app.sim?.on('craft', (m) => {
    if (stopped) return;
    const { v: _v, type: _t, ...telemetry } = m;
    void _v;
    void _t;
    lastActiveCraft = telemetry.mounted || telemetry.tier !== 'none';
    publishCraftTelemetry(app, telemetry);
  });
  if (offCraft) stops.push(offCraft);

  // Sync system reduced-motion setting on boot and on live OS preference changes.
  const win = typeof window !== 'undefined' ? window : undefined;
  const mql =
    win && typeof win.matchMedia === 'function'
      ? win.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
  if (mql) {
    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'setCraftOptions',
      reducedMotion: mql.matches,
    });
    const onChange = (e: MediaQueryListEvent) => {
      if (!stopped) {
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'setCraftOptions',
          reducedMotion: e.matches,
        });
      }
    };
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      stops.push(() => mql.removeEventListener('change', onChange));
    }
  }

  return {
    setCraftTier(tier) {
      if (stopped || !isValidCraftTier(tier)) return;
      if (tier !== 'none' && (lastSimMode === 'fly' || app.readCurrentView?.()?.mode === 'fly')) {
        lastSimMode = 'walk';
        app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
      }
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier });
    },
    setCraftReducedMotion(reducedMotion) {
      if (stopped) return;
      app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'setCraftOptions',
        reducedMotion: Boolean(reducedMotion),
      });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const fn of stops.splice(0)) {
        try {
          fn();
        } catch {
          // Isolate teardown disposers so render-state reset always runs.
        }
      }
      if (lastActiveCraft) {
        lastActiveCraft = false;
        resetCraftRenderState(app);
      } else {
        clearCraftTelemetry(app);
      }
    },
  };
}
