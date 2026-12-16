// Deterministic IEEE-754 math helpers matching `autopilot-kernel.wat` bit-for-bit (#331, #2219).
import { floorMod } from '@arcward/core';

const TWO_PI = 2 * Math.PI;
export const HALF_PI = Math.PI * 0.5;
export const G0_MPS2 = 9.80665;

export function clamp(v: number, lo: number, hi: number): number {
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-9, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function wrapAngleDelta(deltaRad: number): number {
  return floorMod(deltaRad + Math.PI, TWO_PI) - Math.PI;
}

/** Overflow-safe deterministic IEEE-754 hypot2 matching `autopilot-kernel.wat` bit-for-bit. */
export function detHypot2(a: number, b: number): number {
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const m = Math.max(ax, ay);
  if (m === 0) return 0;
  const rx = ax / m;
  const ry = ay / m;
  return m * Math.sqrt(rx * rx + ry * ry);
}

/** Deterministic IEEE-754 atan2 via octant symmetry + pi/6 split + degree-25 Taylor (<= 2 ULP vs libm, 0 ULP vs WAT). */
export function detAtan2(y: number, x: number): number {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  if (ax === 0 && ay === 0) return y;
  const swap = ay > ax;
  const t = swap ? ax / ay : ay / ax;
  let u: number;
  let off: number;
  if (t > 0.2679491924311227) {
    u = (t * 1.7320508075688772 - 1) / (t + 1.7320508075688772);
    off = 0.5235987755982989;
  } else {
    u = t;
    off = 0;
  }
  const u2 = u * u;
  let p = 0.04;
  p = -0.043478260869565216 + u2 * p;
  p = 0.047619047619047616 + u2 * p;
  p = -0.05263157894736842 + u2 * p;
  p = 0.058823529411764705 + u2 * p;
  p = -0.06666666666666667 + u2 * p;
  p = 0.07692307692307693 + u2 * p;
  p = -0.09090909090909091 + u2 * p;
  p = 0.1111111111111111 + u2 * p;
  p = -0.14285714285714285 + u2 * p;
  p = 0.2 + u2 * p;
  p = -0.3333333333333333 + u2 * p;
  let ang = off + (u + u * (u2 * p));
  if (swap) ang = HALF_PI - ang;
  if (x < 0) ang = Math.PI - ang;
  return y < 0 ? -ang : ang;
}
