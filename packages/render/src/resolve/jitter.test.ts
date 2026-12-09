import { describe, expect, it } from 'vitest';
import { mat4, transform, viewProjection } from '../frame/camera.ts';
import { applyJitter, halton, JITTER_PHASES, jitterNdc, jitterPhase, jitterPx } from './jitter.ts';

describe('halton', () => {
  it('is the radical inverse in bases 2 and 3', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((i) => halton(i, 2))).toEqual([
      1 / 2,
      1 / 4,
      3 / 4,
      1 / 8,
      5 / 8,
      3 / 8,
      7 / 8,
      1 / 16,
    ]);
    const base3 = [1, 2, 3, 4, 5, 6].map((i) => halton(i, 3));
    const want = [1 / 3, 2 / 3, 1 / 9, 4 / 9, 7 / 9, 2 / 9];
    for (let i = 0; i < want.length; i++) expect(base3[i]).toBeCloseTo(want[i] as number, 12);
    expect(halton(0, 2)).toBe(0);
    expect(halton(-5, 2)).toBe(0);
    expect(halton(Number.NaN, 2)).toBe(0);
    expect(halton(Number.POSITIVE_INFINITY, 2)).toBe(0);
    expect(() => halton(1, 1)).toThrow(RangeError);
    expect(() => halton(1, 0)).toThrow(RangeError);
    expect(() => halton(1, 2.5)).toThrow(RangeError);
  });
});

describe('jitter', () => {
  it('has 16 phases', () => {
    expect(JITTER_PHASES).toBe(16);
  });

  it('sums to zero over a cycle, in pixels and in NDC', () => {
    const p: [number, number] = [0, 0];
    for (const start of [0, 5, 16, 1000, 16777215]) {
      let sx = 0;
      let sy = 0;
      let nx = 0;
      let ny = 0;
      for (let i = 0; i < JITTER_PHASES; i++) {
        jitterPx(start + i, p);
        sx += p[0];
        sy += p[1];
        jitterNdc(start + i, 1152, 648, p);
        nx += p[0];
        ny += p[1];
      }
      expect(Math.abs(sx)).toBeLessThan(1e-12);
      expect(Math.abs(sy)).toBeLessThan(1e-12);
      expect(Math.abs(nx)).toBeLessThan(1e-14);
      expect(Math.abs(ny)).toBeLessThan(1e-14);
    }
  });

  it('stays inside the pixel and never repeats within a cycle', () => {
    const p: [number, number] = [0, 0];
    const seen = new Set<string>();
    for (let i = 0; i < JITTER_PHASES; i++) {
      jitterPx(i, p);
      expect(Math.abs(p[0])).toBeLessThan(0.5);
      expect(Math.abs(p[1])).toBeLessThan(0.5);
      seen.add(`${p[0]},${p[1]}`);
    }
    expect(seen.size).toBe(JITTER_PHASES);
  });

  it('covers the pixel evenly: every quarter of it gets samples', () => {
    const p: [number, number] = [0, 0];
    const quadrant = [0, 0, 0, 0];
    for (let i = 0; i < JITTER_PHASES; i++) {
      jitterPx(i, p);
      const q = (p[0] >= 0 ? 1 : 0) + (p[1] >= 0 ? 2 : 0);
      quadrant[q] = (quadrant[q] ?? 0) + 1;
    }
    for (const n of quadrant) expect(n).toBeGreaterThanOrEqual(3);
  });

  it('repeats every 16 frames and accepts any frame index', () => {
    const a: [number, number] = [0, 0];
    const b: [number, number] = [0, 0];
    for (const i of [0, 1, 7, 15]) {
      jitterPx(i, a);
      expect(jitterPx(i + 16, b)).toEqual(a);
      expect(jitterPx(i + 16 * 1000, b)).toEqual(a);
      expect(jitterPx(i - 16, b)).toEqual(a);
    }
    expect(jitterPhase(-1)).toBe(15);
    expect(Object.is(jitterPhase(-16), 0)).toBe(true);
    expect(jitterPhase(16.7)).toBe(0);
    expect(jitterPhase(Number.NaN)).toBe(0);
    expect(jitterPhase(Number.POSITIVE_INFINITY)).toBe(0);
    const badNdc: [number, number] = [9, 9];
    jitterNdc(Number.NaN, Number.NaN, 0, badNdc);
    expect(Number.isFinite(badNdc[0])).toBe(true);
    expect(Number.isFinite(badNdc[1])).toBe(true);
  });

  it('converts pixels to NDC with y up', () => {
    const px: [number, number] = [0, 0];
    const ndc: [number, number] = [0, 0];
    for (let i = 0; i < JITTER_PHASES; i++) {
      jitterPx(i, px);
      jitterNdc(i, 800, 450, ndc);
      expect(ndc[0]).toBeCloseTo((2 * px[0]) / 800, 15);
      expect(ndc[1]).toBeCloseTo((-2 * px[1]) / 450, 15);
    }
  });

  it('writes into typed arrays too', () => {
    const f = new Float32Array(4);
    jitterNdc(3, 100, 100, f);
    expect(f[0]).not.toBe(0);
    expect(f[2]).toBe(0);
  });
});

describe('applyJitter', () => {
  const W = 1152;
  const H = 648;
  const toPx = (m: ArrayLike<number>, x: number, y: number, z: number): [number, number] => {
    const c = transform(m as Float64Array, x, y, z, 1, new Float64Array(4));
    const w = c[3] as number;
    return [(((c[0] as number) / w) * 0.5 + 0.5) * W, (0.5 - ((c[1] as number) / w) * 0.5) * H];
  };

  it('moves every point by the jitter in pixels, whatever its depth', () => {
    const vp = viewProjection(0.4, -0.1, 1.1, W / H, mat4());
    const j = mat4();
    const px: [number, number] = [0, 0];
    const ndc: [number, number] = [0, 0];
    for (let i = 0; i < JITTER_PHASES; i++) {
      jitterPx(i, px);
      jitterNdc(i, W, H, ndc);
      applyJitter(vp, ndc[0], ndc[1], j);
      for (const [x, y, z] of [
        [3, 1.2, -0.4],
        [900, 420, 60],
        [50_000, -9000, 800],
      ] as const) {
        const a = toPx(vp, x, y, z);
        const b = toPx(j, x, y, z);
        expect(b[0] - a[0]).toBeCloseTo(px[0], 9);
        expect(b[1] - a[1]).toBeCloseTo(px[1], 9);
      }
    }
  });

  it('is undone by the negated jitter, and may write in place', () => {
    const vp = viewProjection(-1.3, 0.25, 0.9, W / H, mat4());
    const j = Float64Array.from(vp);
    applyJitter(j, 0.0007, -0.0011, j);
    expect(j[0]).not.toBe(vp[0]);
    applyJitter(j, -0.0007, 0.0011, j);
    for (let i = 0; i < 16; i++) expect(j[i]).toBeCloseTo(vp[i] as number, 14);
  });

  it('leaves depth and w alone and ignores non-finite jitter offsets', () => {
    const vp = viewProjection(0.2, 0.1, 1.0, W / H, mat4());
    const j = applyJitter(vp, 0.001, 0.002, mat4());
    for (let c = 0; c < 16; c += 4) {
      expect(j[c + 2]).toBe(vp[c + 2]);
      expect(j[c + 3]).toBe(vp[c + 3]);
    }
    const safe = applyJitter(vp, Number.NaN, Number.POSITIVE_INFINITY, mat4());
    for (let i = 0; i < 16; i++) expect(safe[i]).toBe(vp[i]);

    expect(jitterPx(0, null as unknown as [number, number])).toBeNull();
    expect(jitterNdc(0, 100, 100, null as unknown as [number, number])).toBeNull();
    expect(applyJitter(null as unknown as Float64Array, 0, 0, mat4())).toBeInstanceOf(Float64Array);
  });
});
