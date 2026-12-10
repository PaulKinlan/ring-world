// Lazy controller for `?flags=craft` (#331): synchronizes reduced-motion preference,
// exits debug fly mode automatically when equipping a craft tier, and streams sim
// `'craft'` telemetry to `@arcward/ui` via `bridge.ts`.
import { type CraftTier, type MainToSim, PROTOCOL_VERSION, type RingPos } from '@arcward/core';
import type { App } from '../app.ts';
import { clearCraftTelemetry, publishCraftTelemetry, resetCraftRenderState } from './bridge.ts';
import {
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  type CraftFlightEnvelopeDetail,
  createWebCraftEnvelopeDetail,
  isWebCraftPosOverOptionBWindow,
  resolveWebCraftOptionBBandPairs,
  sampleWebCraftEnvelopeInto,
  type WebCraftFlightRegime,
} from './envelope-bridge.ts';

export {
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  type CraftFlightEnvelopeDetail,
  isWebCraftPosOverOptionBWindow,
  resolveWebCraftOptionBBandPairs,
  type WebCraftFlightRegime,
};

export interface CraftController {
  setCraftTier(tier: CraftTier): void;
  setCraftReducedMotion(reducedMotion: boolean): void;
  /** Returns the latest zero-allocation atmospheric-to-orbital flight envelope snapshot, or `null`. */
  getFlightEnvelope(): Readonly<CraftFlightEnvelopeDetail> | null;
  stop(): void;
}

function isObjectRef(value: unknown): value is object {
  return value !== null && typeof value === 'object';
}

function isValidCraftTier(tier: unknown): tier is CraftTier {
  return tier === 'none' || tier === 'suit' || tier === 'flycycle' || tier === 'ship';
}

function sendSim(app: App, msg: MainToSim): void {
  if (typeof app.sim?.send !== 'function') return;
  try {
    app.sim.send(msg);
  } catch {
    // Isolate closed or detached sim worker ports so controller actions never throw.
  }
}

/** Creates and connects the `?flags=craft` runtime controller for `app`. */
export function createCraftController(app: App): CraftController {
  if (!isObjectRef(app)) {
    return {
      setCraftTier() {},
      setCraftReducedMotion() {},
      getFlightEnvelope() {
        return null;
      },
      stop() {},
    };
  }

  let stopped = false;
  let lastSimMode: 'walk' | 'fly' = 'walk';
  let lastActiveCraft = false;
  let lastPos: RingPos | null = null;
  const envelopeScratch = createWebCraftEnvelopeDetail();
  let hasEnvelope = false;
  const stops: Array<() => void> = [];

  const offView =
    typeof app.sim?.on === 'function'
      ? app.sim.on('view', (m) => {
          if (!stopped && isObjectRef(m)) {
            if (m.mode === 'walk' || m.mode === 'fly') {
              lastSimMode = m.mode;
            }
            if (m.pos && isObjectRef(m.pos) && Number.isFinite(m.pos.h)) {
              lastPos = m.pos;
            }
          }
        })
      : undefined;
  if (typeof offView === 'function') stops.push(offView);

  const offRing =
    typeof app.onRingChange === 'function'
      ? app.onRingChange((next) => {
          if (stopped) return;
          lastSimMode = next?.mode === 'fly' ? 'fly' : 'walk';
          lastPos = null;
          hasEnvelope = false;
          if (lastActiveCraft) {
            lastActiveCraft = false;
            resetCraftRenderState(app);
          } else {
            clearCraftTelemetry(app);
          }
        })
      : undefined;
  if (typeof offRing === 'function') stops.push(offRing);

  const offCraft =
    typeof app.sim?.on === 'function'
      ? app.sim.on('craft', (m) => {
          if (stopped || !isObjectRef(m)) return;
          const { v: _v, type: _t, ...telemetry } = m;
          void _v;
          void _t;
          if (!isValidCraftTier(telemetry.tier)) return;
          lastActiveCraft = Boolean(telemetry.mounted) || telemetry.tier !== 'none';
          publishCraftTelemetry(app, telemetry);

          const pos =
            lastPos ??
            (typeof app.readCurrentView === 'function' ? app.readCurrentView()?.pos : undefined) ??
            null;
          sampleWebCraftEnvelopeInto(app.spec, pos, telemetry, envelopeScratch);
          hasEnvelope = true;
          const doc = typeof document !== 'undefined' ? document : undefined;
          if (doc && typeof doc.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
            try {
              doc.dispatchEvent(
                new CustomEvent(CRAFT_FLIGHT_ENVELOPE_EVENT, { detail: envelopeScratch }),
              );
            } catch {
              // Isolate listener exceptions from live craft telemetry streaming.
            }
          }
        })
      : undefined;
  if (typeof offCraft === 'function') stops.push(offCraft);

  // Sync system reduced-motion setting on boot and on live OS preference changes.
  const win = typeof window !== 'undefined' ? window : undefined;
  const mql =
    win && typeof win.matchMedia === 'function'
      ? win.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
  if (mql) {
    sendSim(app, {
      v: PROTOCOL_VERSION,
      type: 'setCraftOptions',
      reducedMotion: Boolean(mql.matches),
    });
    const onChange = (e: MediaQueryListEvent) => {
      if (!stopped) {
        sendSim(app, {
          v: PROTOCOL_VERSION,
          type: 'setCraftOptions',
          reducedMotion: Boolean(e?.matches),
        });
      }
    };
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      stops.push(() => {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', onChange);
        }
      });
    }
  }

  return {
    setCraftTier(tier) {
      if (stopped || !isValidCraftTier(tier)) return;
      const currentMode =
        typeof app.readCurrentView === 'function' ? app.readCurrentView()?.mode : undefined;
      if (tier !== 'none' && (lastSimMode === 'fly' || currentMode === 'fly')) {
        lastSimMode = 'walk';
        sendSim(app, { v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
      }
      sendSim(app, { v: PROTOCOL_VERSION, type: 'setCraftTier', tier });
    },
    setCraftReducedMotion(reducedMotion) {
      if (stopped) return;
      sendSim(app, {
        v: PROTOCOL_VERSION,
        type: 'setCraftOptions',
        reducedMotion: Boolean(reducedMotion),
      });
    },
    getFlightEnvelope() {
      return hasEnvelope ? envelopeScratch : null;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      lastPos = null;
      hasEnvelope = false;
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
