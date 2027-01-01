import {
  deltaPosS,
  effectiveSpinGravityG,
  floorMod,
  INPUT_BUTTONS,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { discretePressCount } from '../core/input.ts';
import type { System, World } from '../core/types.ts';
import { copyPos, DEFAULT_SPEED_LOG10, getBaseFovRad } from '../core/world.ts';
import { getPlayerGround } from '../player/system.ts';
import {
  isTraversalFeelEnabled,
  isTraversalFeelReducedMotion,
  stepDynamicFov,
  TRAVERSAL_FEEL,
} from '../player/traversal-feel.ts';
import {
  applyWheel,
  type FlyDampedVelocity,
  type FlyFrame,
  flyStep,
  flyStepSmooth,
  resetFlyDampedVelocity,
} from './fly.ts';
import { type InteriorBounds, interiorBoundsInto } from './interior.ts';

interface FlyFeelRuntime {
  vel: FlyDampedVelocity;
  frame: FlyFrame;
  bounds: InteriorBounds;
  speedSeeded: boolean;
  wasFlying: boolean;
  lastRing: RingSpec | null;
  lastPos: RingPos;
  hasLastPos: boolean;
}

const flyFeelRuntimes = new WeakMap<World, FlyFeelRuntime>();

function getOrCreateFlyFeel(world: World): FlyFeelRuntime {
  let rt = flyFeelRuntimes.get(world);
  if (!rt) {
    rt = {
      vel: { velS: 0, velU: 0, velH: 0 },
      frame: { radiusM: 0, omegaRadS: 0, velS: 0 },
      bounds: { maxAbsU: Number.POSITIVE_INFINITY, maxH: Number.POSITIVE_INFINITY },
      speedSeeded: false,
      wasFlying: false,
      lastRing: null,
      lastPos: { ts0: 0, s: 0, u: 0, h: 0 },
      hasLastPos: false,
    };
    flyFeelRuntimes.set(world, rt);
  }
  return rt;
}

const DIRECT_DELTA_MAX_TS0 = 1e11;
const DIRECT_DELTA_MAX_S = 1e12;

function wrapFlyAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  const tiles = circumferenceM / TILE_BASE_M;
  if (!(tiles > 0) || !Number.isFinite(tiles)) return 0;
  const modTs0 = floorMod(pos.ts0, tiles);
  const modS = floorMod(pos.s / TILE_BASE_M, tiles);
  const wrapped = floorMod(modTs0 + modS, tiles) * TILE_BASE_M;
  return Number.isFinite(wrapped) && wrapped >= 0 && wrapped < circumferenceM ? wrapped : 0;
}

function wrapFlyDeltaS(a: Readonly<RingPos>, b: Readonly<RingPos>, circumferenceM: number): number {
  if (
    Math.abs(a.ts0) <= DIRECT_DELTA_MAX_TS0 &&
    Math.abs(b.ts0) <= DIRECT_DELTA_MAX_TS0 &&
    Math.abs(a.s) <= DIRECT_DELTA_MAX_S &&
    Math.abs(b.s) <= DIRECT_DELTA_MAX_S
  ) {
    try {
      const ds = deltaPosS(a, b, circumferenceM);
      if (Number.isFinite(ds)) return ds;
    } catch {
      // Fall through to overflow-safe modular wrap if circumferenceM is non-quantized.
    }
  }
  const sa = wrapFlyAbsS(a, circumferenceM);
  const sb = wrapFlyAbsS(b, circumferenceM);
  const halfC = circumferenceM * 0.5;
  let d = floorMod(sb - sa + halfC, circumferenceM) - halfC;
  if (d <= -halfC) d += circumferenceM;
  if (d > halfC) d -= circumferenceM;
  return d === 0 ? 0 : d;
}

function posChangedExternally(a: RingPos, b: RingPos, circumferenceM: number): boolean {
  if (
    !a ||
    !b ||
    !Number.isFinite(a.ts0) ||
    !Number.isFinite(a.s) ||
    !Number.isFinite(a.u) ||
    !Number.isFinite(a.h) ||
    !Number.isFinite(b.ts0) ||
    !Number.isFinite(b.s) ||
    !Number.isFinite(b.u) ||
    !Number.isFinite(b.h)
  ) {
    return true;
  }
  const ds = wrapFlyDeltaS(a, b, circumferenceM);
  if (!Number.isFinite(ds)) return true;
  return Math.abs(ds) > 1e-6 || Math.abs(a.u - b.u) > 1e-6 || Math.abs(a.h - b.h) > 1e-6;
}

/**
 * The debug fly camera. The fly toggle flips between fly and walk once per discrete press
 * (always available in M1, decision `2026-12-08-fly-camera-controls`); `?flags=fly` only
 * starts in fly mode. When `?flags=traversal-feel` is off, the wheel always sets fly speed
 * and movement is instant; when `?flags=traversal-feel` is on, wheel speed applies only in
 * fly mode, starting speed seeds to 25 m/s, velocity damps smoothly, and dynamic FOV tracks speed.
 */
export const system: System = {
  name: 'fly',
  order: 100,
  tick(world, dtS) {
    if (!world || typeof world !== 'object') return;
    const { input, view, fly, ring } = world;
    if (!input?.cur || !input?.prev || !view?.pos || !fly) return;
    const feelEnabled = isTraversalFeelEnabled(world);
    const wheelDelta = input.cur.wheelAccum - input.prev.wheelAccum;

    // Odd parity honours multiple rapid presses recorded within a single 60 Hz tick.
    if ((discretePressCount(input, INPUT_BUTTONS.flyToggle, 'flyTogglePresses') & 1) === 1) {
      view.mode = view.mode === 'fly' ? 'walk' : 'fly';
    }

    if (!feelEnabled) applyWheel(fly, wheelDelta);

    const rt = getOrCreateFlyFeel(world);
    if (!ring || world.path || view.mode !== 'fly') {
      if (rt.wasFlying) {
        resetFlyDampedVelocity(rt.vel);
        if (world.path) view.fovRad = getBaseFovRad(world);
      }
      rt.wasFlying = false;
      rt.hasLastPos = false;
      rt.lastRing = ring;
      return;
    }

    // Seed brisk 25 m/s starting fly speed once if still at untouched default (10 m/s).
    if (feelEnabled && !rt.speedSeeded) {
      rt.speedSeeded = true;
      if (fly.speedLog10 === DEFAULT_SPEED_LOG10) {
        fly.speedLog10 = TRAVERSAL_FEEL.flyStartSpeedLog10;
      }
    }

    if (feelEnabled) applyWheel(fly, wheelDelta);

    const C = ring.circumferenceM;
    const ringChanged = rt.lastRing !== ring;
    const teleported =
      !rt.wasFlying ||
      !rt.hasLastPos ||
      (Number.isFinite(C) && C > 0 && posChangedExternally(view.prev, rt.lastPos, C));
    if (ringChanged || teleported) {
      resetFlyDampedVelocity(rt.vel);
      if (feelEnabled && (ringChanged || (teleported && rt.wasFlying))) {
        view.fovRad = getBaseFovRad(world);
      }
    }

    const frame = rt.frame;
    frame.radiusM = ring.radiusM;
    frame.omegaRadS = world.spin.omegaRadS;
    frame.velS = 0;
    const bounds = interiorBoundsInto(ring, rt.bounds);
    if (!feelEnabled) {
      flyStep(view, fly, input, C, dtS, getPlayerGround(world, ring), frame, bounds);
    } else {
      const speedMps = flyStepSmooth(
        view,
        fly,
        input,
        C,
        dtS,
        rt.vel,
        TRAVERSAL_FEEL.flyDampingRatePerS,
        getPlayerGround(world, ring),
        frame,
        bounds,
      );
      stepDynamicFov(
        view,
        speedMps,
        dtS,
        isTraversalFeelReducedMotion(world),
        getBaseFovRad(world),
      );
    }

    if (Number.isFinite(ring.radiusM) && ring.radiusM > 0) {
      const g = effectiveSpinGravityG(ring.radiusM, world.spin.omegaRadS, view.pos.h, frame.velS);
      world.spin.effectiveG = Number.isFinite(g) ? g : world.spin.gravityG;
    } else {
      world.spin.effectiveG = world.spin.gravityG;
    }

    copyPos(view.pos, rt.lastPos);
    rt.hasLastPos = true;
    rt.wasFlying = true;
    rt.lastRing = ring;
  },
};
