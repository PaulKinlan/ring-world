// Properties every function must hold: exact periodicity, continuity, range, octave ranges.
import { Pcg32 } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import {
  fbm2,
  gradient2,
  gradient2d,
  type Octaves,
  type Periodic2,
  ridged2,
  smoothRidged2,
  value2,
  warp2,
} from './index.ts';

const SEED = 0x1234_5678;
const P: Periodic2 = { periodX: 37, periodY: 11 };
const O: Octaves = { octaves: 8, lacunarity: 2, gain: 0.5, firstPeriodX: 13, firstPeriodY: 5 };
const OX: Octaves = { ...O, firstPeriodY: 0 }; // wraps along the ring only, like the game
const out = new Float64Array(3);
const out2 = new Float64Array(3);

/** Each function as (x, y) -> numbers, for the shared property tests. */
const FUNCTIONS: Record<string, { px: number; py: number; f: (x: number, y: number) => number[] }> =
  {
    value2: { px: 37, py: 11, f: (x, y) => [value2(SEED, x, y, P)] },
    gradient2: { px: 37, py: 11, f: (x, y) => [gradient2(SEED, x, y, P)] },
    gradient2d: {
      px: 37,
      py: 11,
      f: (x, y) => {
        gradient2d(SEED, x, y, P, out);
        return [...out];
      },
    },
    fbm2: { px: 13, py: 5, f: (x, y) => [fbm2(SEED, x, y, O)] },
    'fbm2 octaves 3..8': { px: 13, py: 5, f: (x, y) => [fbm2(SEED, x, y, O, 3, 8)] },
    ridged2: { px: 13, py: 5, f: (x, y) => [ridged2(SEED, x, y, O)] },
    smoothRidged2: { px: 13, py: 5, f: (x, y) => [smoothRidged2(SEED, x, y, O)] },
    warp2: {
      px: 13,
      py: 5,
      f: (x, y) => {
        warp2(SEED, x, y, O, 1.5, out);
        return [...out];
      },
    },
    'fbm2 no y wrap': { px: 13, py: 0, f: (x, y) => [fbm2(SEED, x, y, OX)] },
  };

/** Random points on a 2^-20 grid, so x + k * period is exact and the test is fair. */
function points(n: number, span: number): [number, number][] {
  const r = new Pcg32(99n);
  return Array.from({ length: n }, () => [
    Math.floor(r.range(-span, span) * 1048576) / 1048576,
    Math.floor(r.range(-span, span) * 1048576) / 1048576,
  ]);
}

const same = (a: number[], b: number[]) =>
  a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

describe.each(Object.entries(FUNCTIONS))('%s', (_name, { px, py, f }) => {
  it('repeats bit for bit after a whole number of periods', () => {
    for (const [x, y] of points(2000, 100)) {
      const base = f(x, y);
      for (const k of [1, -1, 3, 1000]) {
        if (!same(f(x + k * px, y), base)) throw new Error(`x period at ${x},${y},k=${k}`);
        if (py !== 0 && !same(f(x, y + k * py), base)) throw new Error(`y period at ${x},${y}`);
      }
    }
  });

  it('is continuous across lattice cells and across the wrap', () => {
    const eps = 2 ** -30;
    for (const [x, y] of points(300, 40)) {
      const xi = Math.round(x);
      const yi = Math.round(y);
      // Values only (derivatives of the quintic are continuous too, but fbm2's step is 2^7 larger).
      const a = f(xi - eps, y)[0] as number;
      const b = f(xi + eps, y)[0] as number;
      const c = f(x, yi - eps)[0] as number;
      const d = f(x, yi + eps)[0] as number;
      expect(Math.abs(a - b)).toBeLessThan(1e-5);
      expect(Math.abs(c - d)).toBeLessThan(1e-5);
    }
    // The seam: just below the period and just above 0 are neighbours.
    for (let y = 0; y < 3; y += 0.37) {
      expect(Math.abs((f(px - eps, y)[0] as number) - (f(eps, y)[0] as number))).toBeLessThan(1e-5);
    }
  });

  it('stays in [-1, 1] and is not flat', () => {
    let lo = 1;
    let hi = -1;
    for (const [x, y] of points(20000, 50)) {
      const v = f(x, y)[0] as number;
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    // A partial octave range carries only its share of the amplitude (octaves 3..8: 1/16).
    expect(hi - lo).toBeGreaterThan(_name.includes('3..8') ? 0.05 : 0.5);
  });
});

describe('gradient noise', () => {
  it('is 0 at every lattice point', () => {
    for (let x = -5; x < 50; x++)
      for (let y = -3; y < 20; y++) expect(gradient2(SEED, x, y, P) === 0).toBe(true);
  });

  it('gradient2d gives the same value bits as gradient2', () => {
    for (const [x, y] of points(5000, 100)) {
      gradient2d(SEED, x, y, P, out);
      expect(Object.is(out[0], gradient2(SEED, x, y, P))).toBe(true);
    }
  });

  it('gradient2d derivatives match finite differences', () => {
    const h = 1e-6;
    for (const [x, y] of points(500, 30)) {
      gradient2d(SEED, x, y, P, out);
      const dx = (gradient2(SEED, x + h, y, P) - gradient2(SEED, x - h, y, P)) / (2 * h);
      const dy = (gradient2(SEED, x, y + h, P) - gradient2(SEED, x, y - h, P)) / (2 * h);
      expect(out[1]).toBeCloseTo(dx, 4);
      expect(out[2]).toBeCloseTo(dy, 4);
    }
  });

  it('reaches near the ends of its range', () => {
    let m = 0;
    for (const [x, y] of points(200000, 200)) m = Math.max(m, Math.abs(gradient2(SEED, x, y, P)));
    expect(m).toBeGreaterThan(0.8);
  });

  it('depends on the seed', () => {
    expect(gradient2(1, 0.5, 0.5, P)).not.toBe(gradient2(2, 0.5, 0.5, P));
  });
});

describe('octave ranges', () => {
  it('fbm2(0, n) == fbm2(0, k) + fbm2(k, n) within 1e-12', () => {
    for (const [x, y] of points(3000, 100)) {
      for (const k of [0, 1, 3, 7, 8]) {
        const whole = fbm2(SEED, x, y, O, 0, 8);
        const split = fbm2(SEED, x, y, O, 0, k) + fbm2(SEED, x, y, O, k, 8);
        expect(Math.abs(whole - split)).toBeLessThan(1e-12);
        const rw = ridged2(SEED, x, y, O, 0, 8);
        const rs = ridged2(SEED, x, y, O, 0, k) + ridged2(SEED, x, y, O, k, 8);
        expect(Math.abs(rw - rs)).toBeLessThan(1e-12);
        const sw = smoothRidged2(SEED, x, y, O, 0, 8);
        const ss = smoothRidged2(SEED, x, y, O, 0, k) + smoothRidged2(SEED, x, y, O, k, 8);
        expect(Math.abs(sw - ss)).toBeLessThan(1e-12);
      }
    }
  });

  it('defaults to all octaves', () => {
    expect(fbm2(SEED, 1.25, 2.5, O)).toBe(fbm2(SEED, 1.25, 2.5, O, 0, 8));
    expect(ridged2(SEED, 1.25, 2.5, O)).toBe(ridged2(SEED, 1.25, 2.5, O, 0, 8));
  });

  it('a later octave changes faster than an earlier one', () => {
    let coarse = 0;
    let fine = 0;
    for (const [x, y] of points(2000, 20)) {
      coarse += Math.abs(fbm2(SEED, x + 0.01, y, O, 0, 1) - fbm2(SEED, x, y, O, 0, 1));
      fine += Math.abs(fbm2(SEED, x + 0.01, y, O, 4, 5) - fbm2(SEED, x, y, O, 4, 5)) / 0.5 ** 4;
    }
    expect(fine).toBeGreaterThan(coarse * 4);
  });
});

describe('warp2', () => {
  it('with strength 0 is fbm2 at the wrapped point', () => {
    for (const [x, y] of points(500, 30)) {
      warp2(SEED, x, y, O, 0, out);
      expect(out[0]).toBe(fbm2(SEED, x, y, O));
    }
  });

  it('moves the point by at most strength', () => {
    for (const [x, y] of points(500, 30)) {
      warp2(SEED, x, y, O, 0, out2);
      warp2(SEED, x, y, O, 2, out);
      expect(Math.abs((out[1] as number) - (out2[1] as number))).toBeLessThanOrEqual(2);
      expect(Math.abs((out[2] as number) - (out2[2] as number))).toBeLessThanOrEqual(2);
    }
  });
});

describe('wrap', () => {
  it('gives the same bits as floorMod from @arcward/detmath', async () => {
    const { floorMod } = await import('@arcward/detmath');
    const { wrap } = await import('./lattice.ts');
    const r = new Pcg32(17n);
    const periods = [1, 3, 13, 4096, 1 << 20, 2 ** 31];
    const special = [
      0,
      -0,
      1e-300,
      -1e-300,
      -1e-17,
      2 ** 52 + 0.5,
      -(2 ** 52) - 0.5,
      2 ** 60,
      -(2 ** 60),
    ];
    for (const p of periods) {
      for (const x of special) expect(Object.is(wrap(x, p), floorMod(x, p))).toBe(true);
      for (let i = 0; i < 20000; i++) {
        const mag = 2 ** Math.floor(r.range(-20, 60));
        const x = r.range(-1, 1) * mag;
        // Multiples of the period, and just either side of them, are where rounding bites.
        const near = Math.round(x / p) * p + (i % 3) - 1;
        for (const v of [x, near, near + 2 ** -30, near - 2 ** -30]) {
          const a = wrap(v, p);
          if (!Object.is(a, floorMod(v, p))) throw new Error(`wrap(${v}, ${p}) = ${a}`);
        }
      }
    }
  });
});

describe('octave seed cache (#365)', () => {
  it('returns bit-identical fbm2 and ridged2 values across 0, extreme ints, hits, and cache evictions', () => {
    const seeds = [0, -1, 1, 0x7fff_ffff, -0x8000_0000];
    // 600 total seeds exceeds 256 cache slots (and guarantees >= 5 seeds in at least one 2-way set).
    for (let i = 0; i < 595; i++) seeds.push((Math.imul(i + 7, 0x45d9_f3b) ^ 0x1357_9bdf) | 0);

    const x = 3.171875;
    const y = -1.609375;
    // Reference values computed with each seed evaluated back-to-back (exercising the MRU fast path).
    const refFbm = seeds.map((s) => {
      const first = fbm2(s, x, y, O);
      expect(Object.is(fbm2(s, x, y, O), first)).toBe(true);
      return first;
    });
    const refRidged = seeds.map((s) => {
      const first = ridged2(s, x, y, O);
      expect(Object.is(ridged2(s, x, y, O), first)).toBe(true);
      return first;
    });

    // Interleaved reverse pass forces evictions across every set and re-reads cold entries.
    for (let i = seeds.length - 1; i >= 0; i--) {
      const s = seeds[i] as number;
      expect(Object.is(fbm2(s, x, y, O), refFbm[i])).toBe(true);
      expect(Object.is(ridged2(s, x, y, O), refRidged[i])).toBe(true);
    }
    // Hot working set of 16 seeds (multi-province terrain + plant blend) hits cached ways identically.
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 16; i++) {
        const s = seeds[i] as number;
        expect(Object.is(fbm2(s, x, y, O), refFbm[i])).toBe(true);
        expect(Object.is(ridged2(s, x, y, O), refRidged[i])).toBe(true);
      }
    }
  });
});

describe('input guards (#734)', () => {
  it('rejects invalid octave ranges, non-positive/non-finite gain, negative periods, and short out buffers', async () => {
    const { wrap } = await import('./lattice.ts');

    // fbm2 & ridged2 reject invalid octave counts, negative/inverted/NaN bounds, and invalid gain.
    for (const fn of [fbm2, ridged2] as const) {
      expect(() => fn(SEED, 1, 2, { ...O, octaves: 0 })).toThrow(RangeError);
      expect(() => fn(SEED, 1, 2, { ...O, octaves: Number.POSITIVE_INFINITY }, 0, 4)).toThrow(
        RangeError,
      );
      expect(() => fn(SEED, 1, 2, { ...O, octaves: 33 }, 0, 4)).toThrow(RangeError);
      expect(() => fn(SEED, 1, 2, O, -1, 4)).toThrow(RangeError);
      expect(() => fn(SEED, 1, 2, O, 5, 3)).toThrow(RangeError);
      expect(() => fn(SEED, 1, 2, O, 0, Number.NaN)).toThrow(RangeError);
      expect(() => fn(SEED, 1, 2, O, 0, 1.5)).toThrow(RangeError);
      expect(() => fn(SEED, 1, 2, { ...O, gain: 0 })).toThrow(RangeError);
      expect(() => fn(SEED, 1, 2, { ...O, gain: -1 })).toThrow(RangeError);
      expect(() => fn(SEED, 1, 2, { ...O, gain: Number.NaN })).toThrow(RangeError);
    }

    // Empty valid range [k, k) returns 0 cleanly without NaN.
    expect(fbm2(SEED, 1.5, 2.5, O, 3, 3)).toBe(0);
    expect(ridged2(SEED, 1.5, 2.5, O, 3, 3)).toBe(0);

    // Negative, fractional, sub-1, and non-finite wrap periods throw RangeError.
    expect(() => wrap(1.5, -4)).toThrow(RangeError);
    expect(() => wrap(1.5, 0.5)).toThrow(RangeError);
    expect(() => wrap(1.5, 2.5)).toThrow(RangeError);
    expect(() => wrap(1.5, Number.NaN)).toThrow(RangeError);
    expect(() => wrap(1.5, Number.POSITIVE_INFINITY)).toThrow(RangeError);

    expect(() => gradient2(SEED, 2.4, 0, { periodX: 2.5, periodY: 0 })).toThrow(RangeError);
    expect(() => fbm2(SEED, 1, 2, { ...O, firstPeriodX: 2.5 }, 3, 3)).toThrow(RangeError);
    expect(() => ridged2(SEED, 1, 2, { ...O, firstPeriodY: 0.5 }, 3, 3)).toThrow(RangeError);
    expect(() => warp2(SEED, 1, 2, { ...O, firstPeriodX: 0.5 }, 1, out)).toThrow(RangeError);

    // Short output buffers throw RangeError.
    expect(() => gradient2d(SEED, 1, 2, P, new Float64Array(2))).toThrow(RangeError);
    expect(() => warp2(SEED, 1, 2, O, 1, new Float64Array(2))).toThrow(RangeError);
  });

  it('guards null Octaves/Periodic2/out, overflowing gain, and non-finite warp2 strength (#2077)', async () => {
    const { wrap } = await import('./lattice.ts');

    // Null Octaves, Periodic2, and out throw RangeError instead of TypeError.
    expect(() => fbm2(SEED, 1, 2, null as unknown as Octaves)).toThrow(RangeError);
    expect(() => ridged2(SEED, 1, 2, null as unknown as Octaves)).toThrow(RangeError);
    expect(() => warp2(SEED, 1, 2, null as unknown as Octaves, 1, out)).toThrow(RangeError);
    expect(() => warp2(SEED, 1, 2, O, 1, null as unknown as Float64Array)).toThrow(RangeError);
    expect(() => warp2(SEED, 1, 2, O, Number.NaN, out)).toThrow(RangeError);
    expect(() => warp2(SEED, 1, 2, O, Number.POSITIVE_INFINITY, out)).toThrow(RangeError);
    expect(() => value2(SEED, 1, 2, null as unknown as Periodic2)).toThrow(RangeError);
    expect(() => gradient2(SEED, 1, 2, null as unknown as Periodic2)).toThrow(RangeError);
    expect(() => gradient2d(SEED, 1, 2, null as unknown as Periodic2, out)).toThrow(RangeError);
    expect(() => gradient2d(SEED, 1, 2, P, null as unknown as Float64Array)).toThrow(RangeError);

    // Overflowing gain (amp/norm -> Infinity) throws RangeError instead of returning NaN.
    expect(() => fbm2(SEED, 1, 2, { ...O, gain: 1e100 })).toThrow(RangeError);
    expect(() => ridged2(SEED, 1, 2, { ...O, gain: 1e100 })).toThrow(RangeError);

    // Large integer periods like 1e20 remain accepted (matching #1919 wasm parity contract).
    expect(wrap(1.5, 1e20)).toBe(1.5);
    expect(Object.is(wrap(-0, 0), 0)).toBe(true);
    expect(Number.isFinite(fbm2(SEED, 1.5, 2.5, { ...O, firstPeriodX: 1e20 }))).toBe(true);
    expect(Number.isFinite(ridged2(SEED, 1.5, 2.5, { ...O, firstPeriodY: 1e20 }))).toBe(true);

    // Arrays rejected identically to null for Octaves and Periodic2.
    expect(() => fbm2(SEED, 1, 2, [] as unknown as Octaves)).toThrow(RangeError);
    expect(() => ridged2(SEED, 1, 2, [] as unknown as Octaves)).toThrow(RangeError);
    expect(() => warp2(SEED, 1, 2, [] as unknown as Octaves, 1, out)).toThrow(RangeError);
    expect(() => value2(SEED, 1, 2, [] as unknown as Periodic2)).toThrow(RangeError);
    expect(() => gradient2(SEED, 1, 2, [] as unknown as Periodic2)).toThrow(RangeError);
    expect(() => gradient2d(SEED, 1, 2, [] as unknown as Periodic2, out)).toThrow(RangeError);
  });

  it('smoothRidged2 matches ridged2 bit-for-bit at k=0, softens crests C2-continuously, and guards invalid smoothness', () => {
    for (const [x, y] of points(500, 40)) {
      expect(Object.is(smoothRidged2(SEED, x, y, O, 0, 8, 0), ridged2(SEED, x, y, O, 0, 8))).toBe(
        true,
      );
      const sv = smoothRidged2(SEED, x, y, O);
      expect(sv).toBeGreaterThanOrEqual(-1);
      expect(sv).toBeLessThanOrEqual(1);
    }
    // Locate an exact zero-crossing of 1-octave gradient noise via bisection and verify
    // ridged2 exhibits an O(1) slope jump (C0 cusp) while smoothRidged2 has ~0 slope jump (C2).
    const oneOct: Octaves = {
      octaves: 1,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: 13,
      firstPeriodY: 5,
    };
    let y0 = 0.37;
    let lo = -1;
    let hi = -1;
    outer: for (let yy = 0.37; yy < 4.5; yy += 0.7) {
      for (let x = 0.05; x < 12.0; x += 0.05) {
        if (fbm2(SEED, x, yy, oneOct) * fbm2(SEED, x + 0.05, yy, oneOct) < 0) {
          y0 = yy;
          lo = x;
          hi = x + 0.05;
          break outer;
        }
      }
    }
    expect(lo).toBeGreaterThanOrEqual(0);
    for (let it = 0; it < 35; it++) {
      const mid = (lo + hi) * 0.5;
      if (fbm2(SEED, lo, y0, oneOct) * fbm2(SEED, mid, y0, oneOct) <= 0) hi = mid;
      else lo = mid;
    }
    const x0 = (lo + hi) * 0.5;
    const h = 1e-4;
    const slopeJumpRidged = Math.abs(
      (ridged2(SEED, x0 + h, y0, oneOct) - ridged2(SEED, x0, y0, oneOct)) / h -
        (ridged2(SEED, x0, y0, oneOct) - ridged2(SEED, x0 - h, y0, oneOct)) / h,
    );
    const slopeJumpSmooth = Math.abs(
      (smoothRidged2(SEED, x0 + h, y0, oneOct, 0, 1, 0.14) -
        smoothRidged2(SEED, x0, y0, oneOct, 0, 1, 0.14)) /
        h -
        (smoothRidged2(SEED, x0, y0, oneOct, 0, 1, 0.14) -
          smoothRidged2(SEED, x0 - h, y0, oneOct, 0, 1, 0.14)) /
          h,
    );
    expect(slopeJumpRidged).toBeGreaterThan(0.5);
    expect(slopeJumpSmooth).toBeLessThan(0.02);

    expect(() => smoothRidged2(SEED, 1, 2, O, 0, 8, -0.1)).toThrow(RangeError);
    expect(() => smoothRidged2(SEED, 1, 2, O, 0, 8, Number.NaN)).toThrow(RangeError);
    expect(() => smoothRidged2(SEED, 1, 2, O, 0, 8, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
