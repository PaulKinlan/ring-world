// Lazy-loaded `?flags=craft-sonic-cone` event-driven craft telemetry streamer (Refs #2787):
// Maps live craft telemetry + ring-wrapped nose-apex coordinates onto `CraftSonicConePass`
// over its dedicated MessagePort with zero idle rAF polling and zero floating HUD clutter.
import { floorMod, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, dhypot } from '@arcward/detmath';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { UiCraftState } from '@arcward/ui';
import type { App } from '../app.ts';
import { readLatestCraftTelemetry, subscribeCraftTelemetry } from '../craft/bridge.ts';
import {
  type CraftSonicConeSender,
  createCraftSonicConeSender,
  type SonicConeBridgeTier,
  type SonicConeCraftBridgeInput,
} from './render-bridge.ts';

export const SONIC_CONE_SPEED_THRESHOLD_MPS = 120;
export const SONIC_CONE_MIN_AIR_DENSITY = 0.005;

export interface CraftSonicConeSample {
  readonly craft: SonicConeCraftBridgeInput;
  readonly active: boolean;
  readonly speedMps: number;
}

export interface CraftSonicConeController {
  readonly enabled: boolean;
  readonly reducedMotion: boolean;
  setEnabled(enabled: boolean): void;
  setReducedMotion(reduced: boolean): void;
  refreshNow(): void;
  stop(): void;
}

export interface AttachCraftSonicConeOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: CraftSonicConeSender | null;
  readonly win?: Window;
}

const DORMANT_SAMPLE: CraftSonicConeSample = {
  craft: {
    tier: 'none',
    pos: { ts0: 0, s: 0, u: 0, h: 0 },
    velS: 0,
    velU: 0,
    velH: 0,
    speedMps: 0,
    rollRad: 0,
    boostIntensity: 0,
  },
  active: false,
  speedMps: 0,
};

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`). */
export function wrapSonicConeAbsS(pos: RingPos | null | undefined, circM: number): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart = Number.isInteger(tilesPerRing)
    ? floorMod(rawTs0, tilesPerRing) * TILE_BASE_M
    : floorMod(rawTs0, circM) * TILE_BASE_M;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(rawS) ? floorMod(rawS, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return cleanZero(wrapped);
}

/**
 * Pure deterministic mapper from live `UiCraftState` + `RingPos` to wrap-safe
 * `CraftSonicConePass` nose-apex coordinates (`0` banned Math/Date calls).
 */
export function buildSonicConeStateSample(
  spec: RingSpec | null | undefined,
  viewPos: RingPos | null | undefined,
  craft: UiCraftState | null | undefined,
): CraftSonicConeSample {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !viewPos ||
    typeof viewPos !== 'object' ||
    Array.isArray(viewPos) ||
    !craft ||
    typeof craft !== 'object' ||
    Array.isArray(craft) ||
    !craft.mounted ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0 ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return DORMANT_SAMPLE;
  }

  const tier: SonicConeBridgeTier =
    craft.tier === 'flycycle' || craft.tier === 'ship' ? craft.tier : 'none';
  if (tier === 'none') {
    return DORMANT_SAMPLE;
  }

  const airDensity = Number.isFinite(spec.atmosphere?.density) ? spec.atmosphere.density : 0;
  if (airDensity <= SONIC_CONE_MIN_AIR_DENSITY) {
    return DORMANT_SAMPLE;
  }

  const velS = Number.isFinite(craft.velS) ? craft.velS : 0;
  const velU = Number.isFinite(craft.velU) ? craft.velU : 0;
  const velH = Number.isFinite(craft.velH) ? craft.velH : 0;
  const vecLen = dhypot(velS, dhypot(velU, velH));
  const rawSpeed = Number.isFinite(craft.speedMps) ? craft.speedMps : vecLen;
  const speedMps = cleanZero(clamp(rawSpeed, 0, 12_000));
  const boostActive = Boolean(craft.boostActive);

  if (speedMps < SONIC_CONE_SPEED_THRESHOLD_MPS && !boostActive) {
    return DORMANT_SAMPLE;
  }

  const invLen = vecLen > 0.1 ? 1 / vecLen : 1;
  const dirS = vecLen > 0.1 ? velS * invLen : 1;
  const dirU = vecLen > 0.1 ? velU * invLen : 0;
  const dirH = vecLen > 0.1 ? velH * invLen : 0;

  const isShip = tier === 'ship';
  // Place cone apex ahead along the flight heading so the aft-swept vapor skirt & shock diamonds
  // frame the craft cleanly in view rather than clipping behind the near plane.
  const leadM = isShip ? 28 : 14;
  const C = spec.circumferenceM;
  const halfW = spec.widthM * 0.5;
  const absS = wrapSonicConeAbsS(viewPos, C);
  const clampedU = clamp(viewPos.u, -halfW, halfW);
  const apexS = floorMod(absS + dirS * leadM, C);
  const apexU = cleanZero(clamp(clampedU + dirU * leadM, -halfW, halfW));
  const apexH = cleanZero(clamp(viewPos.h + dirH * leadM, -200, 120_000));

  const boostIntensity = boostActive ? cleanZero(clamp(0.65 + speedMps / 450, 0.65, 1.45)) : 0;
  const rollRad = cleanZero(clamp(Number.isFinite(craft.rollRad) ? craft.rollRad : 0, -1.4, 1.4));

  return {
    craft: {
      tier,
      pos: fromAbsS(apexS, C, apexU, apexH),
      velS: cleanZero(dirS * speedMps),
      velU: cleanZero(dirU * speedMps),
      velH: cleanZero(dirH * speedMps),
      speedMps,
      rollRad,
      boostIntensity,
      craftScaleM: isShip ? 2.2 : 1.0,
    },
    active: true,
    speedMps,
  };
}

export function attachCraftSonicCone(
  app: App,
  opts: AttachCraftSonicConeOptions = {},
): CraftSonicConeController {
  const safeOpts: AttachCraftSonicConeOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const win = safeOpts.win ?? globalThis.window;
  const sender: CraftSonicConeSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createCraftSonicConeSender(safeOpts.renderPort) : null);

  let stopped = false;
  let enabled = true;
  let reducedMotion = false;
  let activeSpec: RingSpec | null = null;
  let activeKey = '';
  let lastCraft: UiCraftState | undefined;
  let lastActive = false;
  let mql: MediaQueryList | null = null;
  let unsubRing: (() => void) | undefined;
  let unsubCraft: (() => void) | undefined;

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
    } catch {
      mql = null;
    }
  }

  const pushSample = (craft: UiCraftState | undefined): void => {
    if (stopped || !activeSpec || !activeKey) return;
    if (!enabled) {
      if (lastActive) {
        lastActive = false;
      }
      try {
        sender?.send(activeKey, DORMANT_SAMPLE.craft, { active: false, reducedMotion });
      } catch {
        // Isolate sender failures.
      }
      return;
    }

    let view: ReturnType<NonNullable<App['readCurrentView']>> | null | undefined;
    try {
      view = app?.readCurrentView?.();
    } catch {
      view = undefined;
    }
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 45 };
    const sample = buildSonicConeStateSample(activeSpec, pos, craft);
    const effectiveReduced = reducedMotion || Boolean(craft?.reducedMotion);

    try {
      sender?.send(activeKey, sample.craft, {
        active: sample.active,
        reducedMotion: effectiveReduced,
      });
    } catch {
      // Isolate sender failures.
    }

    if (sample.active !== lastActive) {
      lastActive = sample.active;
      try {
        obs.event('render.craft_sonic_cone.active', {
          active: sample.active,
          tier: sample.craft.tier,
          speedMps: Math.round(sample.speedMps),
        });
      } catch {
        // Isolate telemetry failures.
      }
    }
  };

  const onReducedMotionChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev?.matches);
    try {
      sender?.setReducedMotion(reducedMotion || Boolean(lastCraft?.reducedMotion));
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
    activeSpec = spec;
    try {
      activeKey = ringKey(spec);
    } catch {
      activeKey = '';
    }
    lastActive = false;
    try {
      lastCraft = readLatestCraftTelemetry(app);
    } catch {
      lastCraft = undefined;
    }
    pushSample(lastCraft);
  };

  if (app?.spec) {
    onRing(app.spec);
  } else {
    try {
      sender?.setReducedMotion(reducedMotion);
    } catch {
      // Isolate sender failures.
    }
  }

  try {
    unsubCraft = subscribeCraftTelemetry(app, (telemetry) => {
      if (stopped) return;
      lastCraft = telemetry;
      pushSample(telemetry);
    });
  } catch {
    unsubCraft = undefined;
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
    setEnabled(next: boolean) {
      if (stopped) return;
      const clean = Boolean(next);
      if (enabled === clean) return;
      enabled = clean;
      pushSample(lastCraft);
    },
    setReducedMotion(next: boolean) {
      if (stopped) return;
      const clean = Boolean(next);
      if (reducedMotion === clean) return;
      reducedMotion = clean;
      try {
        sender?.setReducedMotion(reducedMotion || Boolean(lastCraft?.reducedMotion));
      } catch {
        // Isolate sender failures.
      }
    },
    refreshNow() {
      if (!stopped) {
        try {
          lastCraft = readLatestCraftTelemetry(app) ?? lastCraft;
        } catch {
          // Keep lastCraft on read failure.
        }
        pushSample(lastCraft);
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const cleanup of [
        () => unsubCraft?.(),
        () => unsubRing?.(),
        () => mql?.removeEventListener?.('change', onReducedMotionChange),
        () => sender?.clear(activeKey || undefined),
        () => sender?.close(),
      ]) {
        try {
          cleanup();
        } catch {
          // Isolate teardown failures.
        }
      }
      unsubCraft = undefined;
      unsubRing = undefined;
    },
  };
}
