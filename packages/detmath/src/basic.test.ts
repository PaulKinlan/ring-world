import { describe, expect, it } from 'vitest';
import { scalbn } from './bits.ts';
import {
  clamp,
  datan,
  datan2,
  dcos,
  dexp,
  dhypot,
  dlog,
  dpow,
  dsin,
  dsqrt,
  dtan,
  floorMod,
  fract,
  lerp,
  smoothstep,
} from './index.ts';
import { sameBits, toHex } from './testing/table.ts';

const SPECIAL = [
  0,
  -0,
  1,
  -1,
  0.5,
  -0.5,
  2,
  -2,
  3,
  -3,
  2 ** 53,
  2 ** 53 + 2,
  1e300,
  -1e300,
  5e-324,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  Number.NaN,
];

describe('special cases match ECMAScript exactly', () => {
  // These results are fully specified by the language, so Math.* is the reference here.
  const one: [string, (x: number) => number, (x: number) => number][] = [
    ['dsin', dsin, Math.sin],
    ['dcos', dcos, Math.cos],
    ['dtan', dtan, Math.tan],
    ['datan', datan, Math.atan],
    ['dexp', dexp, Math.exp],
    ['dlog', dlog, Math.log],
  ];
  for (const [name, f, g] of one) {
    it(name, () => {
      for (const x of [0, -0, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, -1]) {
        expect(sameBits(f(x), g(x)), `${name}(${x}) = ${toHex(f(x))}`).toBe(true);
      }
    });
  }
  it('dpow', () => {
    for (const x of SPECIAL) {
      for (const y of SPECIAL) {
        const special =
          !Number.isFinite(x) || !Number.isFinite(y) || x === 0 || y === 0 || Math.abs(x) === 1;
        if (special) expect(sameBits(dpow(x, y), x ** y), `dpow(${x}, ${y})`).toBe(true);
      }
    }
    expect(Number.isNaN(dpow(-2, 0.5))).toBe(true);
    expect(Object.is(dpow(-2, 3), -8)).toBe(true);
  });
  it('datan2', () => {
    for (const y of SPECIAL) {
      for (const x of SPECIAL) {
        const special = !Number.isFinite(x) || !Number.isFinite(y) || x === 0 || y === 0;
        if (special)
          expect(sameBits(datan2(y, x), Math.atan2(y, x)), `datan2(${y}, ${x})`).toBe(true);
      }
    }
  });
  it('dhypot', () => {
    for (const x of SPECIAL) {
      for (const y of SPECIAL) {
        const special = !Number.isFinite(x) || !Number.isFinite(y) || x === 0 || y === 0;
        if (special)
          expect(sameBits(dhypot(x, y), Math.hypot(x, y)), `dhypot(${x}, ${y})`).toBe(true);
      }
    }
    // biome-ignore lint/correctness/noPrecisionLoss: the expected double, written in full
    expect(dhypot(1e308, 1e308)).toBe(1.4142135623730952e308);
    expect(dhypot(3e-320, 4e-320)).toBe(5e-320);
  });
});

describe('range reduction', () => {
  it('stays exact up to 2^20 * pi and beyond', () => {
    for (let k = 1; k <= 2 ** 21; k = k * 2 + 1) {
      const x = k * (Math.PI / 2);
      // pi/2 rounded to a double is about 6e-17 below pi/2, so the remainder is tiny but known.
      expect(Math.abs(dsin(x) - Math.sin(x))).toBeLessThan(1e-15);
      expect(Math.abs(dcos(x) - Math.cos(x))).toBeLessThan(1e-15);
    }
    expect(dsin(1e300)).toBe(Math.sin(1e300));
  });
});

describe('dsqrt', () => {
  it('is Math.sqrt', () => {
    expect(dsqrt).toBe(Math.sqrt);
  });
});

describe('clamp', () => {
  it('limits to the range and passes NaN through', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(clamp(0.25, 0, 1)).toBe(0.25);
    expect(Number.isNaN(clamp(Number.NaN, 0, 1))).toBe(true);
  });
});

describe('lerp', () => {
  it('is exact at both ends', () => {
    for (const [a, b] of [
      [0.1, 0.7],
      [-3e10, 7.123],
      [1e300, -1e300],
      [5, 5],
    ] as const) {
      expect(lerp(a, b, 0)).toBe(a);
      expect(lerp(a, b, 1)).toBe(b);
    }
  });
  it('is monotonic in t', () => {
    const a = 0.1;
    const b = 0.7;
    let prev = lerp(a, b, 0);
    for (let i = 1; i <= 4096; i++) {
      const v = lerp(a, b, i / 4096);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
  it('does not overflow between huge endpoints of opposite sign', () => {
    expect(lerp(-1e308, 1e308, 0)).toBe(-1e308);
    expect(lerp(-1e308, 1e308, 1)).toBe(1e308);
    expect(lerp(-1e308, 1e308, 0.5)).toBe(0);
    expect(lerp(1.7e308, -1.7e308, 0.25)).toBeCloseTo(0.85e308, -293);
  });
  it('extrapolates outside [0, 1]', () => {
    expect(lerp(0, 10, 2)).toBe(20);
    expect(lerp(0, 10, -1)).toBe(-10);
  });
});

describe('smoothstep', () => {
  it('matches 3t^2 - 2t^3 and clamps', () => {
    expect(smoothstep(0, 1, 0.5)).toBe(0.5);
    expect(smoothstep(0, 1, -1)).toBe(0);
    expect(smoothstep(0, 1, 2)).toBe(1);
    expect(smoothstep(2, 4, 3)).toBe(0.5);
    expect(smoothstep(0, 1, 0.25)).toBe(0.25 * 0.25 * (3 - 0.5));
  });
  it('does not overflow when edge1 - edge0 exceeds f64 range', () => {
    expect(smoothstep(-1e308, 1e308, -1e308)).toBe(0);
    expect(smoothstep(-1e308, 1e308, 0)).toBe(0.5);
    expect(smoothstep(-1e308, 1e308, 1e308)).toBe(1);
    expect(smoothstep(-1e308, 1e308, 0.5e308)).toBe(smoothstep(-1, 1, 0.5));
    expect(smoothstep(1e308, -1e308, 0)).toBe(0.5);
    expect(Number.isNaN(smoothstep(-1e308, 1e308, Number.NaN))).toBe(true);
  });
});

describe('fract', () => {
  it('is in [0, 1)', () => {
    expect(fract(2.75)).toBe(0.75);
    expect(fract(-2.75)).toBe(0.25);
    expect(fract(-1e-20)).toBe(0.9999999999999999);
    expect(fract(-5e-324)).toBe(0.9999999999999999);
    expect(fract(3)).toBe(0);
  });
});

describe('floorMod', () => {
  it('takes the sign of the divisor', () => {
    expect(floorMod(7, 3)).toBe(1);
    expect(floorMod(-7, 3)).toBe(2);
    expect(floorMod(7, -3)).toBe(-2);
    expect(floorMod(-7, -3)).toBe(-1);
    expect(floorMod(5.5, 2)).toBe(1.5);
    expect(floorMod(-0.5, 2)).toBe(1.5);
  });
  it('never returns n, and returns +0 for -0', () => {
    expect(floorMod(-1e-20, 5)).toBe(0);
    expect(Object.is(floorMod(-0, 3), 0)).toBe(true);
    expect(Object.is(floorMod(-6, 3), 0)).toBe(true);
  });
  it('wraps a ring coordinate', () => {
    const C = 9.5e8;
    expect(floorMod(C + 12.5, C)).toBe(12.5);
    expect(floorMod(-12.5, C)).toBe(C - 12.5);
  });
});

describe('scalbn guards', () => {
  it('returns NaN for NaN exponents, truncates finite non-integer exponents, and preserves normal powers of two', () => {
    expect(scalbn(1.5, 2)).toBe(6);
    expect(scalbn(1.5, -1)).toBe(0.75);
    expect(scalbn(1.5, 2.5)).toBe(6);
    expect(scalbn(1.5, -1.9)).toBe(0.75);
    expect(scalbn(1, Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
    expect(scalbn(1, Number.NEGATIVE_INFINITY)).toBe(0);
    expect(Number.isNaN(scalbn(1, Number.NaN))).toBe(true);
    expect(Number.isNaN(scalbn(0, Number.NaN))).toBe(true);
  });
});
