// Tiny zero-dependency registry linking `?flags=craft` to `ui-onboarding-and-privacy`
// without pulling craft controller wiring into the initial boot chunk (#331).
import { CRAFT_FLAG, type CraftTier, type MainToRender, PROTOCOL_VERSION } from '@arcward/core';
import type { UiCraftState } from '@arcward/ui';
import type { App } from '../app.ts';

export type { CraftTier };

function isObjectRef(value: unknown): value is object {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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
}

type TelemetryListener = (craft: UiCraftState) => void;

const handlers = new WeakMap<App, CraftBridgeHandler>();
const listeners = new WeakMap<App, Set<TelemetryListener>>();
const latestTelemetry = new WeakMap<App, UiCraftState>();
const pendingTier = new WeakMap<App, CraftTier>();
const pendingReducedMotion = new WeakMap<App, boolean>();
const disposed = new WeakSet<App>();

function isCraftFlagOn(app: App): boolean {
  return Array.isArray(app.flags) && app.flags.includes(CRAFT_FLAG);
}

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
  disposed.delete(app);
  handlers.set(app, handler);
  if (pendingReducedMotion.has(app)) {
    const queuedReducedMotion = Boolean(pendingReducedMotion.get(app));
    pendingReducedMotion.delete(app);
    try {
      handler.setCraftReducedMotion(queuedReducedMotion);
    } catch {
      // Isolate pre-registration queue errors from flag registration.
    }
  }
  const queuedTier = pendingTier.get(app);
  if (queuedTier !== undefined) {
    pendingTier.delete(app);
    try {
      handler.setCraftTier(queuedTier);
    } catch {
      // Isolate pre-registration queue errors from flag registration.
    }
  }
  return () => {
    if (handlers.get(app) === handler) {
      handlers.delete(app);
      latestTelemetry.delete(app);
      pendingTier.delete(app);
      pendingReducedMotion.delete(app);
      disposed.add(app);
    }
  };
}

/** Publishes the latest sim `craft` telemetry snapshot to any mounted UI listener and the render worker. */
export function publishCraftTelemetry(app: App, telemetry: UiCraftState): void {
  if (!isObjectRef(app) || !isObjectRef(telemetry)) return;
  latestTelemetry.set(app, telemetry);
  if (handlers.has(app) && typeof app.render?.send === 'function') {
    try {
      app.render.send(toSetCraftStateMessage(telemetry));
    } catch {
      // Isolate detached/throwing render ports so UI and audio listeners still update.
    }
  }
  notifyCraftListeners(app, telemetry);
}

function notifyCraftListeners(app: App, telemetry: UiCraftState): void {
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
}

/** Sends a dismounted reset message to the render worker when tearing down an active craft controller. */
export function resetCraftRenderState(app: App): void {
  if (!isObjectRef(app)) return;
  const reducedMotion = latestTelemetry.get(app)?.reducedMotion ?? false;
  latestTelemetry.delete(app);
  const reset: UiCraftState = {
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
    reducedMotion,
  };
  // Existing subscribers (including the G cycle) must forget the old ring too.
  notifyCraftListeners(app, reset);
  if (typeof app.render?.send !== 'function') return;
  try {
    app.render.send(toSetCraftStateMessage(reset));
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

/**
 * Returns craft UI callbacks whenever `?flags=craft` has registered a bridge OR `craft` is active
 * in `app.flags` (queuing calls cleanly if `mountUi` finishes before `applyFlagsStaggered`).
 */
export function craftUiApi(app: App): {
  initialCraft?: UiCraftState;
  setCraftTier?: (tier: CraftTier) => void;
  setCraftReducedMotion?: (reducedMotion: boolean) => void;
} {
  if (!isObjectRef(app)) return {};
  const registered = handlers.get(app);
  if (!registered && (disposed.has(app) || !isCraftFlagOn(app))) return {};
  return {
    ...(latestTelemetry.get(app) ? { initialCraft: latestTelemetry.get(app) } : {}),
    setCraftTier(tier) {
      if (!isValidCraftTier(tier)) return;
      const live = handlers.get(app);
      if (live) {
        live.setCraftTier(tier);
        return;
      }
      if (!disposed.has(app) && isCraftFlagOn(app)) {
        pendingTier.set(app, tier);
      }
    },
    setCraftReducedMotion(reducedMotion) {
      const safeReducedMotion = Boolean(reducedMotion);
      const live = handlers.get(app);
      if (live) {
        live.setCraftReducedMotion(safeReducedMotion);
        return;
      }
      if (!disposed.has(app) && isCraftFlagOn(app)) {
        pendingReducedMotion.set(app, safeReducedMotion);
      }
    },
  };
}
