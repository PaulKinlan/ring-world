// Creating the world and the few operations main can ask for directly (teleport, ring).
import { emptyInputState, type RingPos, type RingSpec } from '@arcward/core';
import { clampPitch, wrapAngle } from './look.ts';
import { wrapPos } from './pos.ts';
import type { ViewMode, World } from './types.ts';

/** Default vertical field of view: 80 degrees horizontal (21) at 16:9 is about 50.5 vertical. */
export const DEFAULT_FOV_RAD = 2 * Math.atan(Math.tan((80 * Math.PI) / 360) * (9 / 16));
/** Starting fly speed, log10 m/s (10 m/s). */
export const DEFAULT_SPEED_LOG10 = 1;

export function createWorld(flags: Iterable<string> = []): World {
  const f =
    flags != null && typeof (flags as Iterable<string>)[Symbol.iterator] === 'function'
      ? new Set(flags)
      : new Set<string>();
  return {
    tick: 0,
    flags: f,
    ring: null,
    clock: { timeS: 0, scale: 1 },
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
  if (!from || typeof from !== 'object' || !to || typeof to !== 'object') return;
  to.ts0 = from.ts0;
  to.s = from.s;
  to.u = from.u;
  to.h = from.h;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos !== null &&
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
  if (!world || typeof world !== 'object' || !world.view?.pos || !world.view?.prev) return;
  if (isFinitePos(pos)) {
    const C = world.ring?.circumferenceM;
    const p = C !== undefined && Number.isFinite(C) && C > 0 ? wrapPos({ ...pos }, C) : { ...pos };
    copyPos(p, world.view.pos);
    copyPos(p, world.view.prev);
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
  if (!world || typeof world !== 'object') return;
  world.ring = spec !== null && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  const target =
    isFinitePos(spawn) && altM !== undefined && Number.isFinite(altM)
      ? { ...spawn, h: altM }
      : spawn;
  teleport(world, target, look);
}

export function setMode(world: World, mode: ViewMode): void {
  if (!world || typeof world !== 'object' || !world.view || typeof world.view !== 'object') return;
  if (mode !== 'walk' && mode !== 'fly') return;
  world.view.mode = mode;
}

export { copyPos };
