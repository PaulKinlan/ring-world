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

/** Default vertical field of view: 80 degrees horizontal (21) at 16:9 is about 50.5 vertical. */
export const DEFAULT_FOV_RAD = 2 * Math.atan(Math.tan((80 * Math.PI) / 360) * (9 / 16));
/** Starting fly speed, log10 m/s (10 m/s). */
export const DEFAULT_SPEED_LOG10 = 1;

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
