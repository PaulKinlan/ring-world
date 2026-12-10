// Small deterministic random streams for the ruin generators. Kept local so the kit has no
// dependency beyond @arcward/core; the same seed gives the same numbers on every machine.

/** Mixes a seed and a salt into a new unsigned 32-bit seed (a murmur3-style finaliser). */
export function mixSeed(seed: number, salt: number): number {
  let h = (seed ^ Math.imul(salt + 0x9e3779b9, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** A stream of numbers in [0, 1). mulberry32. */
export interface Rng {
  next(): number;
  /** Uniform in [lo, hi). */
  range(lo: number, hi: number): number;
  /** Integer in [lo, hi], both ends included. */
  int(lo: number, hi: number): number;
  /** True with probability p. */
  chance(p: number): boolean;
  /** One of the items, by weight if weights are given. */
  pick<T>(items: readonly T[], weights?: readonly number[]): T;
  /** A new independent stream. */
  fork(salt: number): Rng;
}

export function makeRng(seed: number): Rng {
  let s = seed >>> 0;
  const next = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng: Rng = {
    next,
    range: (lo, hi) => lo + (hi - lo) * next(),
    int: (lo, hi) => lo + Math.min(hi - lo, Math.floor(next() * (hi - lo + 1))),
    chance: (p) => next() < p,
    pick<T>(items: readonly T[], weights?: readonly number[]): T {
      if (!Array.isArray(items) || items.length === 0) throw new Error('pick from an empty list');
      if (!weights)
        return items[Math.min(items.length - 1, Math.floor(next() * items.length))] as T;
      if (!Array.isArray(weights)) throw new Error('pick weights must be an array');
      let total = 0;
      for (let i = 0; i < items.length; i++) {
        const w = weights[i] ?? 0;
        if (!Number.isFinite(w) || w < 0) {
          throw new RangeError(`pick weight at ${i} must be a non-negative finite number`);
        }
        total += w;
      }
      if (!(total > 0)) {
        throw new RangeError('pick weights must sum to a positive number');
      }
      let r = next() * total;
      for (let i = 0; i < items.length; i++) {
        r -= weights[i] ?? 0;
        if (r < 0) return items[i] as T;
      }
      return items[items.length - 1] as T;
    },
    fork: (salt) => makeRng(mixSeed(s, salt)),
  };
  return rng;
}

/** Smooth 1D value noise in about [-1, 1], period-free, from a seed. */
export function noise1(seed: number, x: number): number {
  if (!Number.isFinite(x)) return 0;
  const i = Math.floor(x);
  const f = x - i;
  const a = (mixSeed(seed, i) / 4294967296) * 2 - 1;
  const b = (mixSeed(seed, i + 1) / 4294967296) * 2 - 1;
  const t = f * f * (3 - 2 * f);
  return a + (b - a) * t;
}
