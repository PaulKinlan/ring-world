// Is the ground in the way of the view toward a hunt's subject? Shared by the generator (which
// only sets hunts that have a clear view from somewhere at the place) and by the sim's photo
// check (`sim-vista-check`), so the two can never disagree about what "blocked" means.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { dsqrt } from '@arcward/detmath';

/** Ground height in metres at a ring position. */
export type VistaGround = (ts0: number, s: number, u: number) => number;

/** How far the view toward the subject is checked for ground in the way, metres. */
export const VISTA_SIGHT_RANGE_M = 400;
const SIGHT_STEP_M = 8;
/**
 * A star on the horizon is seen over low ground by its disc and glow, so the sight line never
 * runs flatter than this (as a slope: about 8 degrees).
 */
const MIN_SIGHT_SLOPE = 0.14;
/** Ground must stand this far above the sight line to count as blocking it. */
const SIGHT_CLEARANCE_M = 0.5;

/** `pos` moved by metres along the spin and across, staying a valid ring position. */
export function vistaOffsetPos(
  spec: RingSpec,
  pos: RingPos,
  alongM: number,
  acrossM: number,
): RingPos {
  const along = pos.s + alongM;
  const carry = Math.floor(along / TILE_BASE_M);
  const tiles = spec.circumferenceM / TILE_BASE_M;
  return {
    ts0: floorMod(pos.ts0 + carry, tiles),
    s: along - carry * TILE_BASE_M,
    u: pos.u + acrossM,
    h: pos.h,
  };
}

/**
 * Whether ground stands in the sight line from `eye` along local direction `dir` (x = +s,
 * y = +u, z = up) within `VISTA_SIGHT_RANGE_M`. Looking straight up is never blocked.
 */
export function vistaSightBlocked(
  spec: RingSpec,
  ground: VistaGround,
  eye: RingPos,
  dir: readonly [number, number, number],
): boolean {
  const flat = dsqrt(dir[0] * dir[0] + dir[1] * dir[1]);
  if (!(flat > 1e-6)) return false;
  const slope = Math.max(dir[2] / flat, MIN_SIGHT_SLOPE);
  const ax = dir[0] / flat;
  const ay = dir[1] / flat;
  const halfWidth = spec.widthM / 2;
  // Inside a small cylinder the ground curves up quickly; only the near ground is "in the way".
  const range = Math.min(VISTA_SIGHT_RANGE_M, spec.radiusM * 0.1);
  for (let d = SIGHT_STEP_M; d <= range; d += SIGHT_STEP_M) {
    const at = vistaOffsetPos(spec, eye, ax * d, ay * d);
    if (Math.abs(at.u) > halfWidth) return false;
    const h = ground(at.ts0, at.s, at.u);
    if (Number.isFinite(h) && h > eye.h + slope * d + SIGHT_CLEARANCE_M) return true;
  }
  return false;
}
