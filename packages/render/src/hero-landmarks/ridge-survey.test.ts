import { expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { buildCondenser, surveyRidge } from './ridge.ts';

const ring = debugRing();
const flat = () => 30;

it('samples both sides of the seam and sinks the plinth into the lowest corner', () => {
  const seen: number[] = [];
  const site = surveyRidge(ring, 5, 0, (s, u) => {
    seen.push(s);
    return 30 + u * 0.12;
  });
  expect(site).not.toBeNull();
  expect(seen.every((s) => s >= 0 && s < ring.circumferenceM)).toBe(true);
  expect(seen.some((s) => s > ring.circumferenceM - 20)).toBe(true);
  expect(site?.base).toBeLessThan(30 + 0.12 * 12);
  expect(site?.crown).toBeGreaterThan(85);
});
it('rejects missing, wet, hidden, unstable or window-strip placements', () => {
  for (const bad of [null, Number.NaN, 0, 1])
    expect(surveyRidge(ring, 35, 0, (_s, u) => (u > 30 ? bad : 30))).toBeNull();
  expect(surveyRidge(ring, 35, 0, (s) => (s > 100 && s < 110 ? 200 : 30))).toBeNull();
  expect(surveyRidge(ring, 35, 0, (_s, u) => 30 + u)).toBeNull();
  expect(surveyRidge(ring, 35, 0, (s, u) => (s === 35 && u === 0 ? null : 30))).toBeNull();
  expect(surveyRidge(ring, 35, ring.widthM / 2 - 20, flat)).toBeNull();
  const cylinder = { ...ring, ends: 'caps' as const, bands: 6 };
  expect(surveyRidge(cylinder, ring.circumferenceM / 4, 0, flat)).toBeNull();
  expect(surveyRidge(cylinder, ring.circumferenceM / 12, 0, flat)).not.toBeNull();
});
it.each([0, 0.12, -0.21])('keeps the upper sky slot and mesh budget on grade %s', (grade) => {
  const site = surveyRidge(ring, 35, 0, (_s, u) => 30 + grade * u);
  if (!site) throw new Error('flat site rejected');
  const { vertices, indices } = buildCondenser(site);
  expect(indices.length).toBeLessThan(6000);
  expect(indices.length).toBeGreaterThan(0);
  expect(vertices.every(Number.isFinite)).toBe(true);
  expect(Math.max(...indices)).toBeLessThan(vertices.length / 8);
  for (let i = 0; i < vertices.length; i += 8) {
    expect(
      Math.hypot(vertices[i + 4] as number, vertices[i + 5] as number, vertices[i + 6] as number),
    ).toBeCloseTo(1, 5);
    expect((vertices[i + 2] as number) + site.base).toBeLessThanOrEqual(site.crown + 0.001);
  }
  const sides = new Set<number>();
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [0, 1, 2].map((j) => (indices[i + j] as number) * 8);
    if (tri.some((k) => (vertices[k + 2] as number) > 40)) {
      const ys = tri.map((k) => vertices[k + 1] as number);
      expect(Math.min(...ys) > 2 || Math.max(...ys) < -2).toBe(true);
      sides.add(Math.sign(ys[0] as number));
    }
  }
  expect(sides.size).toBe(2);
});

it('fits the complete compact mesh on the 24 m survey pad under the 12 m crown', () => {
  const site = surveyRidge(ring, 35, 0, flat, 'pad');
  if (!site) throw new Error('compact site rejected');
  const { vertices } = buildCondenser(site);
  let peak = -Infinity;
  for (let i = 0; i < vertices.length; i += 8) {
    const x = site.s - 35 + (vertices[i] as number);
    const y = site.u + (vertices[i + 1] as number);
    expect(Math.abs(x)).toBeLessThan(12);
    expect(Math.abs(y)).toBeLessThan(12);
    expect(x).toBeLessThan(-4);
    peak = Math.max(peak, site.base + (vertices[i + 2] as number));
  }
  expect(peak).toBeCloseTo(42, 5);
});
