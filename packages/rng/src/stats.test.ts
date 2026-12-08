// Statistical smoke tests. They catch broken mixing, not subtle bias.
import { describe, expect, it } from 'vitest';
import { hash2, hash3, Pcg32, seed32, seedFromName, toUnit } from './index.ts';

const S = seed32(seedFromName('stats'));
const N = 1024;

/** Chi-square of counts against a uniform expectation. */
function chiSquare(counts: Uint32Array, total: number): number {
  const e = total / counts.length;
  let x = 0;
  for (const c of counts) x += ((c - e) * (c - e)) / e;
  return x;
}

function bump(a: Uint32Array, i: number, by = 1): void {
  a[i] = (a[i] as number) + by;
}

// For 255 degrees of freedom the 99.9th percentile is about 330.5.
const CHI_255_P999 = 330.5;

describe('hash2 over a 1024 x 1024 grid', () => {
  const grid = new Uint32Array(N * N);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) grid[y * N + x] = hash2(S, x - 512, y - 512);

  it('has mean near 0.5', () => {
    let sum = 0;
    for (const h of grid) sum += toUnit(h);
    // Standard error of the mean of 2^20 uniforms is about 0.00028.
    expect(Math.abs(sum / grid.length - 0.5)).toBeLessThan(0.002);
  });

  it('has uniform low and high bytes (chi-square)', () => {
    const low = new Uint32Array(256);
    const high = new Uint32Array(256);
    for (const h of grid) {
      bump(low, h & 0xff);
      bump(high, h >>> 24);
    }
    expect(chiSquare(low, grid.length)).toBeLessThan(CHI_255_P999);
    expect(chiSquare(high, grid.length)).toBeLessThan(CHI_255_P999);
  });

  it('has no correlation between neighbours (low-bit pairs and Pearson r)', () => {
    for (const [dx, dy] of [
      [1, 0],
      [0, 1],
      [1, 1],
    ] as const) {
      const pairs = new Uint32Array(256); // low nibble of a point and of its neighbour
      let sxy = 0;
      let sx = 0;
      let sxx = 0;
      let n = 0;
      for (let y = 0; y < N - dy; y++) {
        for (let x = 0; x < N - dx; x++) {
          const a = grid[y * N + x] as number;
          const b = grid[(y + dy) * N + x + dx] as number;
          bump(pairs, ((a & 0xf) << 4) | (b & 0xf));
          const ua = toUnit(a) - 0.5;
          const ub = toUnit(b) - 0.5;
          sxy += ua * ub;
          sx += ua;
          sxx += ua * ua;
          n++;
        }
      }
      expect(chiSquare(pairs, n)).toBeLessThan(CHI_255_P999);
      const r = (sxy / n - (sx / n) ** 2) / (sxx / n - (sx / n) ** 2);
      expect(Math.abs(r)).toBeLessThan(0.005);
    }
  });
});

describe('avalanche', () => {
  // Flipping any one input bit should flip each output bit with probability near 1/2.
  function check(f: (s: number, a: number, b: number, c: number) => number, arg: number) {
    const trials = 4000;
    let next = 12345;
    const rnd = () => {
      next = (Math.imul(next, 1664525) + 1013904223) >>> 0;
      return next;
    };
    let worst = 0;
    for (let bit = 0; bit < 32; bit++) {
      const flips = new Uint32Array(32);
      for (let t = 0; t < trials; t++) {
        const args = [rnd(), rnd() | 0, rnd() | 0, rnd() | 0] as [number, number, number, number];
        const h0 = f(...args);
        args[arg] = ((args[arg] as number) ^ (1 << bit)) | 0;
        const d = h0 ^ f(...args);
        for (let o = 0; o < 32; o++) bump(flips, o, (d >>> o) & 1);
      }
      for (const c of flips) worst = Math.max(worst, Math.abs(c / trials - 0.5));
    }
    // 4000 trials: standard error ~0.008; 0.05 is over 6 sigma.
    expect(worst).toBeLessThan(0.05);
  }
  const h2 = (s: number, x: number, y: number) => hash2(s, x, y);
  const h3 = (s: number, x: number, y: number, z: number) => hash3(s, x, y, z);
  it('hash2 on the seed, x and y', () => {
    check(h2, 0);
    check(h2, 1);
    check(h2, 2);
  });
  it('hash3 on x, y and z', () => {
    check(h3, 1);
    check(h3, 2);
    check(h3, 3);
  });
});

describe('Pcg32 stream', () => {
  it('has mean near 0.5 and uniform low bytes', () => {
    const r = new Pcg32(seedFromName('stream'));
    const n = 1 << 20;
    const low = new Uint32Array(256);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const u = r.nextU32();
      bump(low, u & 0xff);
      sum += toUnit(u);
    }
    expect(Math.abs(sum / n - 0.5)).toBeLessThan(0.002);
    expect(chiSquare(low, n)).toBeLessThan(CHI_255_P999);
  });

  it('gives different streams for neighbouring seeds', () => {
    const a = new Pcg32(1000n);
    const b = new Pcg32(1001n);
    let same = 0;
    for (let i = 0; i < 1000; i++) if (a.nextU32() === b.nextU32()) same++;
    expect(same).toBeLessThan(3);
  });
});
