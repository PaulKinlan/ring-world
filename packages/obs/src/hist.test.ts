import { describe, expect, it } from 'vitest';
import { HIST_MAX_MS, HIST_MIN_MS, Hist } from './hist.ts';

function exact(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? 0;
}

// Deterministic generator so the test never flakes.
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 0.5) / 2 ** 32;
  };
}

describe('Hist', () => {
  it.each([
    ['frame times around 8 ms', (r: () => number) => 6 + 4 * r()],
    [
      'log-normal, 0.1 ms to 200 ms',
      (r: () => number) => Math.exp(Math.log(0.1) + r() * Math.log(2000)),
    ],
    [
      'bimodal: fast frames plus hitches',
      (r: () => number) => (r() < 0.97 ? 2 + r() : 40 + 20 * r()),
    ],
  ])('percentiles within one bucket (8%%) of exact: %s', (_label, draw) => {
    const r = lcg(42);
    const h = new Hist('t');
    const xs: number[] = [];
    for (let i = 0; i < 20000; i++) {
      const v = draw(r);
      xs.push(v);
      h.add(v);
    }
    xs.sort((a, b) => a - b);
    for (const q of [0.5, 0.95, 0.99]) {
      const want = exact(xs, q);
      expect(Math.abs(h.percentile(q) - want) / want).toBeLessThan(0.08);
    }
    expect(h.max).toBe(xs[xs.length - 1]);
    expect(h.count).toBe(20000);
  });

  it('clamps values outside the bucket range and never reports above max', () => {
    const h = new Hist('t');
    h.add(HIST_MIN_MS / 10);
    h.add(HIST_MAX_MS * 5);
    expect(h.percentile(0)).toBeGreaterThanOrEqual(0);
    expect(h.percentile(1)).toBe(HIST_MAX_MS * 5);
    const one = new Hist('one');
    one.add(3);
    expect(one.percentile(0.99)).toBeLessThanOrEqual(3);
  });

  it('resets', () => {
    const h = new Hist('t');
    h.add(1);
    h.reset();
    expect(h.summary()).toEqual({ count: 0, p50: 0, p95: 0, p99: 0, max: 0 });
  });

  it('ignores non-finite or negative samples and guards percentile q (#730)', () => {
    const h = new Hist('t');
    h.add(Number.NaN);
    h.add(Number.POSITIVE_INFINITY);
    h.add(Number.NEGATIVE_INFINITY);
    h.add(-1);
    expect(h.summary()).toEqual({ count: 0, p50: 0, p95: 0, p99: 0, max: 0 });

    h.add(4);
    h.add(Number.POSITIVE_INFINITY);
    expect(h.count).toBe(1);
    expect(h.max).toBe(4);
    expect(h.percentile(Number.NaN)).toBe(0);
    expect(h.percentile(-0.5)).toBe(h.percentile(0));
    expect(h.percentile(1.5)).toBe(4);

    // Huge extreme values keep percentile finite and <= max.
    const huge = new Hist('huge');
    huge.add(1e308);
    expect(Number.isFinite(huge.percentile(0.5))).toBe(true);
    expect(huge.percentile(1)).toBeLessThanOrEqual(1e308);
  });
});
