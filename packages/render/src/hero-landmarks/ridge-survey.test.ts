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
  const cylinder = { ...ring, ends: 'caps' as const, bands: 6 };
  expect(surveyRidge(cylinder, ring.circumferenceM / 4, 0, flat)).toBeNull();
  expect(surveyRidge(cylinder, ring.circumferenceM / 12, 0, flat)).not.toBeNull();
});
it('keeps the upper sky slot and a fixed vertex budget across grades', () => {
  const site = surveyRidge(ring, 35, 0, flat);
  if (!site) throw new Error('flat site rejected');
  const { vertices, indices } = buildCondenser(site);
  expect(indices.length).toBeLessThan(6000);
  expect(indices.length).toBeGreaterThan(0);
  expect(vertices.every(Number.isFinite)).toBe(true);
  expect(Math.max(...indices)).toBeLessThan(vertices.length / 8);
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
