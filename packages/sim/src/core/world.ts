// Creating the world and the few operations main can ask for directly (teleport, ring, spin).
import {
  applySpinToRingSpec,
  clampSpinSpeedMps,
  effectiveSpinGravityG,
  emptyInputState,
  isZeroSpinRing,
  type RingPos,
  type RingSpec,
  spinGravityG,
  spinOmegaRadS,
  spinRotationPeriodS,
  spinSpeedForGravity,
} from '@arcward/core';
import { clampPitch, wrapAngle } from './look.ts';
import { wrapPos } from './pos.ts';
import type { SpinState, ViewMode, World } from './types.ts';

/** Default horizontal field of view in degrees at 16:9 (design 21). */
export const DEFAULT_FOV_DEG = 80;
/** Minimum comfort horizontal field of view in degrees (design 30, #4857). */
export const MIN_FOV_DEG = 50;
/** Maximum horizontal field of view in degrees (design 21 & 30, #4857). */
export const MAX_FOV_DEG = 110;
/** Upper safety clamp (radians) for vertical FOV including dynamic speed boost. */
export const MAX_DYNAMIC_FOV_RAD = Math.PI - 0.1;

/** Clamps a horizontal FOV in degrees into `[MIN_FOV_DEG, MAX_FOV_DEG]` (fallback `DEFAULT_FOV_DEG`). */
export function clampFovDeg(fovDeg: number): number {
  if (!Number.isFinite(fovDeg)) return DEFAULT_FOV_DEG;
  return Math.min(MAX_FOV_DEG, Math.max(MIN_FOV_DEG, fovDeg));
}

/** Converts a 16:9 horizontal field of view (degrees) to vertical field of view (radians). */
export function horizontalFovDegToVerticalRad(fovDeg: number): number {
  const clamped = clampFovDeg(fovDeg);
  return 2 * Math.atan(Math.tan((clamped * Math.PI) / 360) * (9 / 16));
}

/** Converts a vertical field of view (radians) to a clamped 16:9 horizontal FOV (degrees). */
export function verticalFovRadToHorizontalDeg(fovRad: number): number {
  if (!Number.isFinite(fovRad) || fovRad <= 0 || fovRad >= Math.PI) return DEFAULT_FOV_DEG;
  const deg = (360 / Math.PI) * Math.atan(Math.tan(fovRad * 0.5) * (16 / 9));
  return clampFovDeg(deg);
}

/** Default vertical field of view: 80 degrees horizontal (21) at 16:9 is about 50.5 vertical. */
export const DEFAULT_FOV_RAD =
  2 * Math.atan(Math.tan((DEFAULT_FOV_DEG * Math.PI) / 360) * (9 / 16));
/** Minimum base vertical field of view (radians, corresponding to `MIN_FOV_DEG` horizontal at 16:9). */
export const MIN_FOV_RAD = horizontalFovDegToVerticalRad(MIN_FOV_DEG);
/** Maximum base vertical field of view (radians, corresponding to `MAX_FOV_DEG` horizontal at 16:9). */
export const MAX_FOV_RAD = horizontalFovDegToVerticalRad(MAX_FOV_DEG);
/** Starting fly speed, log10 m/s (10 m/s). */
export const DEFAULT_SPEED_LOG10 = 1;

const worldBaseFovRad = new WeakMap<World, number>();

/** Clamps a base vertical FOV (radians) into `[MIN_FOV_RAD, MAX_FOV_RAD]`. */
export function clampBaseFovRad(fovRad: number): number {
  if (!Number.isFinite(fovRad)) return DEFAULT_FOV_RAD;
  return Math.min(MAX_FOV_RAD, Math.max(MIN_FOV_RAD, fovRad));
}

/** Returns the player's configured resting vertical FOV (radians) for `world`. */
export function getBaseFovRad(world: World | null | undefined): number {
  const stored = world ? worldBaseFovRad.get(world) : undefined;
  return stored !== undefined && Number.isFinite(stored) ? stored : DEFAULT_FOV_RAD;
}

/** Updates the player's resting vertical FOV (radians), preserving any active dynamic boost. */
export function setFovRad(world: World, fovRad: number): number {
  if (!world?.view) return DEFAULT_FOV_RAD;
  const prevBase = getBaseFovRad(world);
  const nextBase = clampBaseFovRad(fovRad);
  const currentBoost =
    Number.isFinite(world.view.fovRad) && world.view.fovRad > prevBase
      ? world.view.fovRad - prevBase
      : 0;
  worldBaseFovRad.set(world, nextBase);
  world.view.fovRad = Math.min(MAX_DYNAMIC_FOV_RAD, nextBase + currentBoost);
  return nextBase;
}

/** Updates the player's resting horizontal FOV (degrees, 16:9 reference) in `world`. */
export function setFovDeg(world: World, fovDeg: number): number {
  return setFovRad(world, horizontalFovDegToVerticalRad(fovDeg));
}

function createSpinState(): SpinState {
  return {
    spinMps: 0,
    omegaRadS: 0,
    gravityG: 1,
    rotationS: 0,
    nominalSpinMps: 0,
    effectiveG: 1,
  };
}

interface SpinRingCacheEntry {
  baseRing: RingSpec | null;
  spinRing: RingSpec | null;
  lastSpinMps: number;
}

const spinRingCache = new WeakMap<World, SpinRingCacheEntry>();

function validPosNum(v: number | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function initSpinFromSpec(spin: SpinState, spec: RingSpec): void {
  const zero = isZeroSpinRing(spec);
  const validR = validPosNum(spec.radiusM);
  let nominalSpin = 0;
  if (!zero) {
    if (validPosNum(spec.spinMps)) {
      nominalSpin = spec.spinMps;
    } else if (validR) {
      const fallbackG = validPosNum(spec.gravityG) ? spec.gravityG : 1;
      nominalSpin = spinSpeedForGravity(spec.radiusM, fallbackG);
    }
  }
  const omega = validR ? spinOmegaRadS(spec.radiusM, nominalSpin) : 0;
  let g = 1;
  if (zero) {
    g = 0;
  } else if (validPosNum(spec.gravityG) && !validPosNum(spec.spinMps)) {
    g = spec.gravityG;
  } else if (validR && nominalSpin > 0) {
    g = spinGravityG(spec.radiusM, nominalSpin);
  } else if (validPosNum(spec.gravityG)) {
    g = spec.gravityG;
  }
  const rotS =
    validPosNum(spec.rotationS) && spec.spinMps === nominalSpin
      ? spec.rotationS
      : validPosNum(spec.circumferenceM)
        ? spinRotationPeriodS(spec.circumferenceM, nominalSpin)
        : 0;

  spin.spinMps = nominalSpin;
  spin.nominalSpinMps = nominalSpin;
  spin.omegaRadS = omega;
  spin.gravityG = g;
  spin.rotationS = rotS;
  spin.effectiveG = g;
}

export function createWorld(flags: Iterable<string> = []): World {
  const f = new Set<string>();
  if (flags != null && typeof (flags as Iterable<unknown>)[Symbol.iterator] === 'function') {
    for (const flag of flags) {
      if (typeof flag === 'string') f.add(flag);
    }
  }
  return {
    tick: 0,
    flags: f,
    ring: null,
    clock: { timeS: 0, scale: 1 },
    spin: createSpinState(),
    view: {
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      prev: { ts0: 0, s: 0, u: 0, h: 0 },
      yaw: 0,
      pitch: 0,
      fovRad: DEFAULT_FOV_RAD,
      mode: f.has('fly') ? 'fly' : 'walk',
    },
    input: { cur: emptyInputState(), prev: emptyInputState(), primed: false },
    path: null,
    fly: { speedLog10: DEFAULT_SPEED_LOG10 },
    outbox: [],
  };
}

function copyPos(from: RingPos, to: RingPos): void {
  if (!from || !to) return;
  to.ts0 = from.ts0;
  to.s = from.s;
  to.u = from.u;
  to.h = from.h;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Moves the view at once. The previous position moves too, so render does not
 * interpolate across the jump. Ends any scripted path.
 */
export function teleport(world: World, pos: RingPos, look: readonly [number, number]): void {
  if (!world?.view) return;
  if (isFinitePos(pos)) {
    const C = world.ring?.circumferenceM;
    copyPos(pos, world.view.pos);
    if (C !== undefined && Number.isFinite(C) && C > 0) {
      wrapPos(world.view.pos, C);
    }
    copyPos(world.view.pos, world.view.prev);
  }
  if (Array.isArray(look)) {
    if (Number.isFinite(look[0])) world.view.yaw = wrapAngle(look[0]);
    if (Number.isFinite(look[1])) world.view.pitch = clampPitch(look[1]);
  }
  world.path = null;
}

export function setRing(
  world: World,
  spec: RingSpec,
  spawn: RingPos,
  look: readonly [number, number],
  altM?: number,
): void {
  if (!world || !spec || typeof spec !== 'object' || Array.isArray(spec)) return;
  world.ring = spec;
  spinRingCache.delete(world);
  initSpinFromSpec(world.spin, spec);
  const target =
    isFinitePos(spawn) && altM !== undefined && Number.isFinite(altM)
      ? { ...spawn, h: altM }
      : spawn;
  teleport(world, target, look);
  if (validPosNum(spec.radiusM)) {
    const h = Number.isFinite(world.view.pos.h) ? Math.max(0, world.view.pos.h) : 0;
    world.spin.effectiveG = effectiveSpinGravityG(spec.radiusM, world.spin.omegaRadS, h, 0);
  }
}

/** Updates the live spin rate (m/s) and recomputes omega, rim gravity, period, and local effectiveG without mutating `world.ring` identity. */
export function setSpin(world: World, spinMps: number): void {
  const ring = world.ring;
  if (!ring || !validPosNum(ring.radiusM)) return;
  const clamped = clampSpinSpeedMps(ring.radiusM, spinMps);
  world.spin.spinMps = clamped;
  world.spin.omegaRadS = spinOmegaRadS(ring.radiusM, clamped);
  world.spin.gravityG = spinGravityG(ring.radiusM, clamped);
  world.spin.rotationS = validPosNum(ring.circumferenceM)
    ? spinRotationPeriodS(ring.circumferenceM, clamped)
    : 0;
  const h = Number.isFinite(world.view.pos.h) ? Math.max(0, world.view.pos.h) : 0;
  world.spin.effectiveG = effectiveSpinGravityG(ring.radiusM, world.spin.omegaRadS, h, 0);
}

/**
 * Returns `world.ring` with live `spin` state applied (cached per `(world.ring, spin.spinMps)`
 * with zero per-tick allocations) while keeping `world.ring` itself stable for worldgen caches.
 */
export function activeSpinRing(world: World): RingSpec | null {
  const base = world.ring;
  if (!base) return null;
  const curSpin = world.spin.spinMps;
  let entry = spinRingCache.get(world);
  if (!entry && curSpin === world.spin.nominalSpinMps && !isZeroSpinRing(base)) {
    return base;
  }
  if (!entry || entry.baseRing !== base || entry.lastSpinMps !== curSpin || !entry.spinRing) {
    const prev = entry && entry.baseRing === base && entry.spinRing ? entry.spinRing : base;
    const spinRing = applySpinToRingSpec(prev, curSpin, world.clock.timeS);
    entry = { baseRing: base, spinRing, lastSpinMps: curSpin };
    spinRingCache.set(world, entry);
  }
  return entry.spinRing;
}

export function setMode(world: World, mode: ViewMode): void {
  if (!world?.view) return;
  if (mode !== 'walk' && mode !== 'fly') return;
  world.view.mode = mode;
}

export { copyPos };
