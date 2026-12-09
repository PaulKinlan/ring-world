// Seeded draws. Every field has its own stream, derived from the ring seed and a label, so
// overriding one property never shifts the values drawn for the others.
import type { Seed } from '@arcward/core';
import { clamp, dexp, dlog } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';

export type Range = readonly [number, number];

/** A stream for one field of one ring. */
export function stream(seed: Seed, label: string): Pcg32 {
  return new Pcg32(deriveSeed(seed, 'ringspec', label));
}

/** One uniform in [0, 1) for one field of one ring. */
export function unit(seed: Seed, label: string): number {
  return stream(seed, label).nextFloat();
}

export function lerp(r: Range, u: number): number {
  return r[0] + (r[1] - r[0]) * u;
}

/** Uniform in log space: for ranges that span orders of magnitude. */
export function logLerp(r: Range, u: number): number {
  if (r[0] === r[1]) return r[0];
  const a = dlog(r[0]);
  const b = dlog(r[1]);
  return clamp(dexp(a + (b - a) * u), r[0], r[1]);
}

export function inRange(v: number, r: Range): boolean {
  return v >= r[0] && v <= r[1];
}

export function clampTo(v: number, r: Range): number {
  return clamp(v, r[0], r[1]);
}

/**
 * Weighted pick: walk the list in its given (sorted) order. Items of weight 0 are never
 * drawn. If every weight is 0, the first item is returned.
 */
export function weighted<T>(items: readonly T[], weight: (t: T) => number, u: number): T {
  if (!items || typeof items.length !== 'number' || items.length <= 0) {
    throw new RangeError('weighted: empty list');
  }
  let total = 0;
  for (const it of items) {
    const w = weight(it);
    if (Number.isFinite(w) && w > 0) total += w;
  }
  if (!(total > 0) || !Number.isFinite(total)) {
    for (const it of items) {
      if (weight(it) === Number.POSITIVE_INFINITY) return it;
    }
    return items[0] as T;
  }
  const safeU = Number.isFinite(u) ? Math.min(1, Math.max(0, u)) : 0;
  let x = safeU * total;
  for (const it of items) {
    const raw = weight(it);
    const w = Number.isFinite(raw) && raw > 0 ? raw : 0;
    if (w > 0 && x < w) return it;
    x -= w;
  }
  // Rounding at the top end: the last item with weight.
  for (let i = items.length - 1; i >= 0; i--) {
    const raw = weight(items[i] as T);
    if (Number.isFinite(raw) && raw > 0) return items[i] as T;
  }
  return items[0] as T;
}

/** Distance in log space from v to a range, 0 inside it. */
export function logDistance(v: number, r: Range): number {
  if (
    !Number.isFinite(v) ||
    v <= 0 ||
    !Number.isFinite(r[0]) ||
    r[0] <= 0 ||
    !Number.isFinite(r[1]) ||
    r[1] <= 0
  ) {
    return Number.POSITIVE_INFINITY;
  }
  if (v < r[0]) return dlog(r[0]) - dlog(v);
  if (v > r[1]) return dlog(v) - dlog(r[1]);
  return 0;
}

/** A usable number from an override: finite, and positive when `positive` is set. */
export function usable(v: number | undefined, positive: boolean): v is number {
  return typeof v === 'number' && Number.isFinite(v) && (!positive || v > 0);
}
