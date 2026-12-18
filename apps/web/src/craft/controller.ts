// Lazy controller for `?flags=craft` (#331): synchronizes reduced-motion preference,
// exits debug fly mode automatically when equipping a craft tier, and streams sim
// `'craft'` telemetry to `@arcward/ui` via `bridge.ts`.
import { type CraftTier, type MainToSim, PROTOCOL_VERSION, type RingPos } from '@arcward/core';
import type { App } from '../app.ts';
import { clearCraftTelemetry, publishCraftTelemetry, resetCraftRenderState } from './bridge.ts';
import {
  CRAFT_AUTOPILOT_HANDOFF_EVENT,
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  type CraftAutopilotHandoffDetail,
  type CraftFlightEnvelopeDetail,
  createWebCraftEnvelopeDetail,
  FLIGHT_AUTOPILOT_STATE_EVENT,
  isWebCraftPosOverOptionBWindow,
  parseAutopilotActiveDetail,
  resolveWebCraftOptionBBandPairs,
  sampleWebCraftEnvelopeInto,
  type WebCraftFlightRegime,
} from './envelope-bridge.ts';

export {
  CRAFT_AUTOPILOT_HANDOFF_EVENT,
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  type CraftAutopilotHandoffDetail,
  type CraftFlightEnvelopeDetail,
  FLIGHT_AUTOPILOT_STATE_EVENT,
  isWebCraftPosOverOptionBWindow,
  parseAutopilotActiveDetail,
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
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteRingPos(pos: unknown): pos is RingPos {
  if (!isObjectRef(pos)) return false;
  const r = pos as Record<string, unknown>;
  return (
    Object.hasOwn(r, 'ts0') &&
    Object.hasOwn(r, 's') &&
    Object.hasOwn(r, 'u') &&
    Object.hasOwn(r, 'h') &&
    typeof r.ts0 === 'number' &&
    Number.isFinite(r.ts0) &&
    typeof r.s === 'number' &&
    Number.isFinite(r.s) &&
    typeof r.u === 'number' &&
    Number.isFinite(r.u) &&
    typeof r.h === 'number' &&
    Number.isFinite(r.h)
  );
}

function safeReadCurrentView(
  app: App,
): ReturnType<NonNullable<App['readCurrentView']>> | undefined {
  if (typeof app.readCurrentView !== 'function') return undefined;
  try {
    return app.readCurrentView();
  } catch {
    return undefined;
  }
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
  let lastMountedCraft = false;
  let lastPos: RingPos | null = null;
  const envelopeScratch = createWebCraftEnvelopeDetail();
  let hasEnvelope = false;
  const stops: Array<() => void> = [];
  const doc = typeof document !== 'undefined' ? document : undefined;
  const win = typeof window !== 'undefined' ? window : undefined;

  const dispatchDocEvent = (name: string, detail: unknown): void => {
    if (!doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent !== 'function')
      return;
    try {
      doc.dispatchEvent(new CustomEvent(name, { detail, bubbles: true }));
    } catch {
      // Isolate listener exceptions from live craft telemetry streaming.
    }
  };

  const offView =
    typeof app.sim?.on === 'function'
      ? app.sim.on('view', (m) => {
          if (!stopped && isObjectRef(m)) {
            if (m.mode === 'walk' || m.mode === 'fly') {
              lastSimMode = m.mode;
            }
            if (isFiniteRingPos(m.pos)) {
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
            lastMountedCraft = false;
            resetCraftRenderState(app);
          } else {
            lastMountedCraft = false;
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
          lastMountedCraft = Boolean(telemetry.mounted);
          publishCraftTelemetry(app, telemetry);

          const pos = lastPos ?? safeReadCurrentView(app)?.pos ?? null;
          sampleWebCraftEnvelopeInto(app.spec, pos, telemetry, envelopeScratch);
          hasEnvelope = true;
          dispatchDocEvent(CRAFT_FLIGHT_ENVELOPE_EVENT, envelopeScratch);
        })
      : undefined;
  if (typeof offCraft === 'function') stops.push(offCraft);

  // Passive WeakSet-deduplicated doc + win listener for Autopilot engagement:
  // when Autopilot engages while a craft is mounted, yield craft cleanly to avoid mode tug-of-war.
  const seenAutopilotEvents = new WeakSet<Event>();
  const onAutopilotState = (ev: Event) => {
    if (stopped || seenAutopilotEvents.has(ev)) return;
    seenAutopilotEvents.add(ev);
    const active = parseAutopilotActiveDetail((ev as CustomEvent).detail);
    if (active === true && lastMountedCraft) {
      lastMountedCraft = false;
      sendSim(app, { v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'none' });
    }
  };
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener(FLIGHT_AUTOPILOT_STATE_EVENT, onAutopilotState, { passive: true });
    stops.push(() => {
      if (typeof doc.removeEventListener === 'function') {
        doc.removeEventListener(FLIGHT_AUTOPILOT_STATE_EVENT, onAutopilotState);
      }
    });
  }
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener(FLIGHT_AUTOPILOT_STATE_EVENT, onAutopilotState, { passive: true });
    stops.push(() => {
      if (typeof win.removeEventListener === 'function') {
        win.removeEventListener(FLIGHT_AUTOPILOT_STATE_EVENT, onAutopilotState);
      }
    });
  }

  // Sync system reduced-motion setting on boot and on live OS preference changes.
  let mql: MediaQueryList | null = null;
  if (win && typeof win.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
    } catch {
      mql = null;
    }
  }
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
      try {
        mql.addEventListener('change', onChange);
        const targetMql = mql;
        stops.push(() => {
          if (typeof targetMql.removeEventListener === 'function') {
            targetMql.removeEventListener('change', onChange);
          }
        });
      } catch {
        // Ignore matchMedia listener failures on restricted host environments.
      }
    }
  }

  return {
    setCraftTier(tier) {
      if (stopped || !isValidCraftTier(tier)) return;
      const currentMode = safeReadCurrentView(app)?.mode;
      // Foot is an explicit exit too, even when free flight paused a mounted tier.
      if (lastSimMode === 'fly' || currentMode === 'fly') {
        lastSimMode = 'walk';
        sendSim(app, { v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
      }
      if (tier === 'flycycle' || tier === 'ship') {
        lastMountedCraft = true;
        const handoff: CraftAutopilotHandoffDetail = { action: 'yield-autopilot', tier };
        dispatchDocEvent(CRAFT_AUTOPILOT_HANDOFF_EVENT, handoff);
      } else if (tier === 'none') {
        lastMountedCraft = false;
        hasEnvelope = false;
        const handoff: CraftAutopilotHandoffDetail = { action: 'craft-dismounted', tier: 'none' };
        dispatchDocEvent(CRAFT_AUTOPILOT_HANDOFF_EVENT, handoff);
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
        lastMountedCraft = false;
        resetCraftRenderState(app);
      } else {
        lastMountedCraft = false;
        clearCraftTelemetry(app);
      }
    },
  };
}
