// The inside of a closed cylinder (`ends: 'caps'`): how far the view may go towards the end caps
// and the spin axis. An open ring has neither, so its bounds are infinite.
import type { RingPos, RingSpec } from '@arcward/core';

/** Clearance (m) the view keeps from an end cap and from the spin axis. */
export const INTERIOR_CLEARANCE_M = 2;

/** Limits on a position inside a habitat; `Infinity` where nothing closes that direction. */
export interface InteriorBounds {
  /** Largest `|u|`, metres. */
  maxAbsU: number;
  /** Largest `h`, metres. */
  maxH: number;
}

function limit(sizeM: number): number {
  return Number.isFinite(sizeM) && sizeM > INTERIOR_CLEARANCE_M
    ? sizeM - INTERIOR_CLEARANCE_M
    : Number.POSITIVE_INFINITY;
}

/** Writes the interior bounds of `ring` into `out` and returns it. */
export function interiorBoundsInto(
  ring: Pick<RingSpec, 'ends' | 'radiusM' | 'widthM'>,
  out: InteriorBounds,
): InteriorBounds {
  const closed = ring.ends === 'caps';
  out.maxAbsU = closed ? limit(ring.widthM / 2) : Number.POSITIVE_INFINITY;
  out.maxH = closed ? limit(ring.radiusM) : Number.POSITIVE_INFINITY;
  return out;
}

/**
 * The part of a step `delta` from `from` that stays within `max`. A step that starts beyond the
 * bound may only come back, so a view placed outside on purpose is never pulled in.
 */
export function boundedStep(from: number, delta: number, max: number): number {
  return delta > 0 && from + delta > max ? Math.max(0, max - from) : delta;
}

/** `boundedStep` for a bound on both sides of zero. */
export function boundedStepAbs(from: number, delta: number, maxAbs: number): number {
  return delta < 0 ? -boundedStep(-from, -delta, maxAbs) : boundedStep(from, delta, maxAbs);
}

/** Moves `pos` inside `bounds`, in place. */
export function clampInside(pos: RingPos, bounds: Readonly<InteriorBounds>): void {
  pos.u = Math.min(bounds.maxAbsU, Math.max(-bounds.maxAbsU, pos.u));
  pos.h = Math.min(bounds.maxH, pos.h);
}
