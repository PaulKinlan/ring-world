// Accuracy against the engine's Math.* over a dense sweep, shared by the Node run
// (src/accuracy.test.ts) and the Chromium run (src/accuracy.browser.test.ts). Math.* is
// not exactly specified, so this only bounds our error; the golden vectors are what pin
// determinism. It lives outside src/ because it calls Math.sin and friends, which the
// determinism check bans in src/ outside test files.
import { describe, expect, it } from 'vitest';
import { datan, datan2, dcos, dexp, dhypot, dlog, dpow, dsin, dtan } from '../src/index.ts';
import { ulpDistance } from '../src/testing/table.ts';

const N = 50_000;

/** Deterministic stream in [0, 1) (LCG), so a failure always reproduces. */
function stream(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Random magnitude 2^lo .. 2^hi, random sign if signed. */
function mag(r: () => number, lo: number, hi: number, signed = true): number {
  const v = (1 + r()) * 2 ** Math.floor(lo + r() * (hi - lo));
  return signed && r() < 0.5 ? -v : v;
}

function sweep(
  f: (a: number, b: number) => number,
  g: (a: number, b: number) => number,
  gen: () => [number, number],
): { max: number; at: number[] } {
  let max = 0;
  let at: number[] = [];
  for (let i = 0; i < N; i++) {
    const [a, b] = gen();
    const d = ulpDistance(f(a, b), g(a, b));
    if (d > max) {
      max = d;
      at = [a, b, f(a, b), g(a, b)];
    }
  }
  return { max, at };
}

const LIMIT = 2 ** 20 * Math.PI;

export function accuracySuite(engine: string): void {
  describe(`accuracy against Math.* (under 2 ulp, ${engine})`, () => {
    const r = stream(1);
    const trigArg = (): [number, number] => {
      const k = r();
      if (k < 0.5) return [(r() * 2 - 1) * 8, 0];
      if (k < 0.8) return [(r() * 2 - 1) * LIMIT, 0]; // the full required range
      return [mag(r, -30, 21), 0];
    };
    const cases: [
      string,
      (a: number, b: number) => number,
      (a: number, b: number) => number,
      () => [number, number],
    ][] = [
      ['dsin', (x) => dsin(x), (x) => Math.sin(x), trigArg],
      ['dcos', (x) => dcos(x), (x) => Math.cos(x), trigArg],
      ['dtan', (x) => dtan(x), (x) => Math.tan(x), trigArg],
      ['datan', (x) => datan(x), (x) => Math.atan(x), () => [mag(r, -40, 70), 0]],
      [
        'datan2',
        (y, x) => datan2(y, x),
        (y, x) => Math.atan2(y, x),
        () => [mag(r, -30, 30), mag(r, -30, 30)],
      ],
      ['dexp', (x) => dexp(x), (x) => Math.exp(x), () => [(r() * 2 - 1) * 740, 0]],
      [
        'dlog',
        (x) => dlog(x),
        (x) => Math.log(x),
        () => [r() < 0.5 ? 0.5 + r() * 1.5 : mag(r, -1000, 1000, false), 0],
      ],
      [
        'dpow',
        (x, y) => dpow(x, y),
        (x, y) => x ** y,
        () =>
          r() < 0.5 ? [r() * 10, (r() * 2 - 1) * 60] : [mag(r, -40, 40, false), (r() * 2 - 1) * 20],
      ],
    ];
    for (const [name, f, g, gen] of cases) {
      it(name, () => {
        const { max, at } = sweep(f, g, gen);
        expect(max, `worst case ${at.join(', ')}`).toBeLessThan(2);
      });
    }

    // V8's Math.hypot sums scaled squares in plain double arithmetic and can be 2 ulp out,
    // so dhypot is held to an exact reference instead: correctly rounded sqrt(x^2 + y^2).
    it('dhypot (within 1 ulp of the exact value)', () => {
      const { max, at } = sweep(
        (x, y) => dhypot(x, y),
        (x, y) => exactHypot(x, y),
        () =>
          r() < 0.5 ? [mag(r, -20, 20), mag(r, -20, 20)] : [mag(r, -500, 500), mag(r, -500, 500)],
      );
      expect(max, `worst case ${at.join(', ')}`).toBeLessThanOrEqual(1);
    });

    it('dhypot agrees with Math.hypot within 2 ulp', () => {
      const { max, at } = sweep(
        (x, y) => dhypot(x, y),
        (x, y) => Math.hypot(x, y),
        () => [mag(r, -20, 20), mag(r, -20, 20)],
      );
      expect(max, `worst case ${at.join(', ')}`).toBeLessThanOrEqual(2);
    });
  });
}

// ---- exact reference for hypot, in BigInt ----

const DV = new DataView(new ArrayBuffer(8));

/** x = m * 2^e with integer m (normal x only). */
function split(x: number): [bigint, number] {
  DV.setFloat64(0, Math.abs(x));
  const b = DV.getBigUint64(0);
  const e = Number(b >> 52n);
  return [(b & 0xfffffffffffffn) | (1n << 52n), e - 1075];
}

function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = 1n << BigInt((n.toString(2).length >> 1) + 1);
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/** sqrt(x^2 + y^2) rounded to nearest, ties to even (normal, non-overflowing results). */
function exactHypot(x: number, y: number): number {
  const [mx, ex] = split(x);
  const [my, ey] = split(y);
  const e = Math.min(ex, ey);
  const X = mx << BigInt(ex - e);
  const Y = my << BigInt(ey - e);
  let s = X * X + Y * Y; // hypot^2 = s * 2^(2e)
  // Scale so the integer root has at least 55 bits (53 + guard + round).
  let shift = Math.max(0, 112 - s.toString(2).length);
  shift += shift & 1;
  s <<= BigInt(shift);
  const root = isqrt(s);
  const sticky = root * root !== s;
  const len = root.toString(2).length;
  const drop = BigInt(len - 53);
  let m = root >> drop;
  const rest = root & ((1n << drop) - 1n);
  const half = 1n << (drop - 1n);
  // Round to nearest; an exact tie (rest = half, nothing below) goes to even.
  if (rest > half || (rest === half && (sticky || (m & 1n) === 1n))) m += 1n;
  // value = m * 2^(drop + e - shift/2)
  const exp2 = Number(drop) + e - shift / 2;
  return Number(m) * 2 ** exp2;
}
