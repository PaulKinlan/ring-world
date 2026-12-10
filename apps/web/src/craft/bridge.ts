// Tiny zero-dependency registry linking `?flags=craft` to `ui-onboarding-and-privacy`
// without pulling craft controller wiring into the initial boot chunk (#331).
import { type CraftTier, type MainToRender, PROTOCOL_VERSION } from '@arcward/core';
import type { UiCraftState } from '@arcward/ui';
import type { App } from '../app.ts';
import {
  CRAFT_COMPANIONS_TOGGLE_EVENT,
  CRAFT_TOGGLE_EVENT,
  type CraftCompanionSuite,
  createCraftCompanionSuite,
} from './companion-suite.ts';

export type { CraftTier };

function isObjectRef(value: unknown): value is object {
  return value !== null && typeof value === 'object';
}

function isValidCraftTier(tier: unknown): tier is CraftTier {
  return tier === 'none' || tier === 'suit' || tier === 'flycycle' || tier === 'ship';
}

function finiteOr(v: number, fallback: number): number {
  const n = Number.isFinite(v) ? v : fallback;
  return n === 0 ? 0 : n;
}

function toSetCraftStateMessage(
  telemetry: UiCraftState,
): Extract<MainToRender, { type: 'setCraftState' }> {
  return {
    v: PROTOCOL_VERSION,
    type: 'setCraftState',
    tier: isValidCraftTier(telemetry.tier) ? telemetry.tier : 'none',
    mounted: Boolean(telemetry.mounted),
    speedMps: finiteOr(telemetry.speedMps, 0),
    velS: finiteOr(telemetry.velS, 0),
    velU: finiteOr(telemetry.velU, 0),
    velH: finiteOr(telemetry.velH, 0),
    altAglM: finiteOr(telemetry.altAglM, 0),
    energy: finiteOr(telemetry.energy, 0),
    boostActive: Boolean(telemetry.boostActive),
    overWater: Boolean(telemetry.overWater),
    grounded: Boolean(telemetry.grounded),
    airDensity: finiteOr(telemetry.airDensity, 1),
    effectiveG: finiteOr(telemetry.effectiveG, 1),
    rollRad: finiteOr(telemetry.rollRad, 0),
    reducedMotion: Boolean(telemetry.reducedMotion),
  };
}

export interface CraftBridgeHandler {
  setCraftTier(tier: CraftTier): void;
  setCraftReducedMotion(reducedMotion: boolean): void;
  setCompanionsEnabled?(enabled: boolean): void;
  isCompanionsEnabled?(): boolean;
}

type TelemetryListener = (craft: UiCraftState) => void;

const handlers = new WeakMap<App, CraftBridgeHandler>();
const suites = new WeakMap<App, CraftCompanionSuite>();
const listeners = new WeakMap<App, Set<TelemetryListener>>();
const latestTelemetry = new WeakMap<App, UiCraftState>();

/** Registers synchronous UI callbacks while `?flags=craft` is active; returns a disposer. */
export function registerCraftBridge(app: App, handler: CraftBridgeHandler): () => void {
  if (
    !isObjectRef(app) ||
    !isObjectRef(handler) ||
    typeof handler.setCraftTier !== 'function' ||
    typeof handler.setCraftReducedMotion !== 'function'
  ) {
    return () => {};
  }
  handlers.set(app, handler);

  const prevSuite = suites.get(app);
  if (prevSuite) {
    prevSuite.stop();
    suites.delete(app);
  }
  const suite = createCraftCompanionSuite(app, {
    initialCraft: latestTelemetry.get(app),
  });
  suites.set(app, suite);

  const stops: Array<() => void> = [];
  if (typeof app.sim?.on === 'function') {
    const offView = app.sim.on('view', (m) => {
      if (isObjectRef(m) && (m.mode === 'walk' || m.mode === 'fly')) {
        suite.onViewMode(m.mode);
      }
    });
    if (typeof offView === 'function') stops.push(offView);
  }
  if (typeof app.onRingChange === 'function') {
    const offRing = app.onRingChange((next) => {
      suite.onViewMode(next?.mode === 'fly' ? 'fly' : 'walk');
    });
    if (typeof offRing === 'function') stops.push(offRing);
  }

  const win = typeof window !== 'undefined' ? window : undefined;
  const doc = typeof document !== 'undefined' ? document : undefined;
  const onCompanionsToggle = (ev: Event): void => {
    const detail = (ev as CustomEvent<{ enabled?: boolean }> | null)?.detail;
    if (detail && typeof detail.enabled === 'boolean') {
      suite.setEnabled(detail.enabled);
    } else {
      suite.setEnabled(!suite.isEnabled());
    }
  };
  const onCraftToggle = (ev: Event): void => {
    const detail = (ev as CustomEvent<{ enabled?: boolean; tier?: CraftTier }> | null)?.detail;
    const latest = latestTelemetry.get(app);
    const active = Boolean(latest?.mounted) || (latest !== undefined && latest.tier !== 'none');
    let nextTier: CraftTier;
    if (detail?.enabled === false) {
      nextTier = 'none';
    } else if (detail && isValidCraftTier(detail.tier)) {
      nextTier = detail.tier;
    } else {
      nextTier = active ? 'none' : 'flycycle';
    }
    suite.onCraftTierRequested(nextTier);
    handlers.get(app)?.setCraftTier(nextTier);
  };
  win?.addEventListener?.(CRAFT_COMPANIONS_TOGGLE_EVENT, onCompanionsToggle);
  doc?.addEventListener?.(CRAFT_COMPANIONS_TOGGLE_EVENT, onCompanionsToggle);
  win?.addEventListener?.(CRAFT_TOGGLE_EVENT, onCraftToggle);
  doc?.addEventListener?.(CRAFT_TOGGLE_EVENT, onCraftToggle);
  stops.push(() => {
    win?.removeEventListener?.(CRAFT_COMPANIONS_TOGGLE_EVENT, onCompanionsToggle);
    doc?.removeEventListener?.(CRAFT_COMPANIONS_TOGGLE_EVENT, onCompanionsToggle);
    win?.removeEventListener?.(CRAFT_TOGGLE_EVENT, onCraftToggle);
    doc?.removeEventListener?.(CRAFT_TOGGLE_EVENT, onCraftToggle);
  });

  return () => {
    if (suites.get(app) === suite) {
      suites.delete(app);
    }
    for (const fn of stops.splice(0)) {
      try {
        fn();
      } catch {
        // Isolate teardown disposer errors.
      }
    }
    suite.stop();
    if (handlers.get(app) === handler) {
      handlers.delete(app);
      latestTelemetry.delete(app);
    }
  };
}

/** Publishes the latest sim `craft` telemetry snapshot to any mounted UI listener and the render worker. */
export function publishCraftTelemetry(app: App, telemetry: UiCraftState): void {
  if (!isObjectRef(app) || !isObjectRef(telemetry)) return;
  latestTelemetry.set(app, telemetry);
  suites.get(app)?.onCraft(telemetry);
  if (handlers.has(app) && typeof app.render?.send === 'function') {
    try {
      app.render.send(toSetCraftStateMessage(telemetry));
    } catch {
      // Isolate detached/throwing render ports so UI and audio listeners still update.
    }
  }
  const set = listeners.get(app);
  if (!set) return;
  for (const fn of [...set]) {
    try {
      fn(telemetry);
    } catch {
      // Isolate throwing UI listeners so sibling subscribers still receive updates.
    }
  }
}

/** Returns the latest active `craft` telemetry snapshot for `app`, or `undefined` if inactive. */
export function readLatestCraftTelemetry(app: App): UiCraftState | undefined {
  if (!isObjectRef(app)) return undefined;
  return latestTelemetry.get(app);
}

/** Clears cached `craft` telemetry for `app` (e.g., on ring swap or controller teardown). */
export function clearCraftTelemetry(app: App): void {
  if (!isObjectRef(app)) return;
  latestTelemetry.delete(app);
  suites.get(app)?.onCraft({ tier: 'none', mounted: false });
}

/** Sends a dismounted reset message to the render worker when tearing down an active craft controller. */
export function resetCraftRenderState(app: App): void {
  if (!isObjectRef(app)) return;
  latestTelemetry.delete(app);
  suites.get(app)?.onCraft({ tier: 'none', mounted: false });
  if (typeof app.render?.send !== 'function') return;
  try {
    app.render.send({
      v: PROTOCOL_VERSION,
      type: 'setCraftState',
      tier: 'none',
      mounted: false,
      speedMps: 0,
      velS: 0,
      velU: 0,
      velH: 0,
      altAglM: 0,
      energy: 0,
      boostActive: false,
      overWater: false,
      grounded: true,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: false,
    });
  } catch {
    // Isolate detached/terminated render ports during teardown or ring switch.
  }
}

/** Subscribes to live `craft` telemetry snapshots for `app`, replaying the latest if present. */
export function subscribeCraftTelemetry(app: App, listener: TelemetryListener): () => void {
  if (!isObjectRef(app) || typeof listener !== 'function') {
    return () => {};
  }
  let set = listeners.get(app);
  if (!set) {
    set = new Set();
    listeners.set(app, set);
  }
  set.add(listener);
  const latest = latestTelemetry.get(app);
  if (latest) {
    try {
      listener(latest);
    } catch {
      // Isolate replay exceptions so callers still receive the unsubscribe handle.
    }
  }
  let unsubscribed = false;
  return () => {
    if (unsubscribed) return;
    unsubscribed = true;
    set.delete(listener);
    if (set.size === 0 && listeners.get(app) === set) listeners.delete(app);
  };
}

/** Returns craft UI callbacks only when `?flags=craft` has registered a bridge for `app`. */
export function craftUiApi(app: App): {
  initialCraft?: UiCraftState;
  setCraftTier?: (tier: CraftTier) => void;
  setCraftReducedMotion?: (reducedMotion: boolean) => void;
  setCompanionsEnabled?: (enabled: boolean) => void;
  isCompanionsEnabled?: () => boolean;
} {
  if (!isObjectRef(app) || !handlers.has(app)) return {};
  return {
    ...(latestTelemetry.get(app) ? { initialCraft: latestTelemetry.get(app) } : {}),
    setCraftTier(tier) {
      if (isValidCraftTier(tier)) {
        suites.get(app)?.onCraftTierRequested(tier);
        handlers.get(app)?.setCraftTier(tier);
      }
    },
    setCraftReducedMotion(reducedMotion) {
      handlers.get(app)?.setCraftReducedMotion(Boolean(reducedMotion));
    },
    setCompanionsEnabled(enabled) {
      const suite = suites.get(app);
      if (suite) {
        suite.setEnabled(Boolean(enabled));
      } else {
        handlers.get(app)?.setCompanionsEnabled?.(Boolean(enabled));
      }
    },
    isCompanionsEnabled() {
      return suites.get(app)?.isEnabled() ?? handlers.get(app)?.isCompanionsEnabled?.() ?? true;
    },
  };
}
