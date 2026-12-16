import { expect, it } from 'vitest';
import { buildWaterHouseMesh } from './water-house-mesh.ts';

it.each([false, true])(
  'keeps the 12 m fork and open approach inside the pad (completed=%s)',
  (completed) => {
    const { vertices, indices, surfaceStart } = buildWaterHouseMesh(completed);
    expect(vertices.byteLength + indices.byteLength + 128).toBeLessThan(256 * 1024);
    expect(vertices.every(Number.isFinite)).toBe(true);
    expect(indices.every((i) => i < vertices.length / 8)).toBe(true);
    let crown = -Infinity;
    let blocked = false;
    for (let i = 0; i < vertices.length; i += 8) {
      const s = vertices[i] as number,
        u = vertices[i + 1] as number,
        h = vertices[i + 2] as number;
      if (Math.abs(s) > 12 || Math.abs(u) > 12) throw new Error('Off the surveyed pad');
      if (s > 2.3 && Math.abs(u) < 0.56 && h > 0.5 && h < 2.25) blocked = true;
      crown = Math.max(crown, h);
    }
    expect(blocked).toBe(false);
    expect(crown).toBeCloseTo(12);
    let min = Infinity,
      max = -Infinity;
    for (const index of indices.subarray(surfaceStart)) {
      const i = index * 8;
      const s = vertices[i] as number,
        u = vertices[i + 1] as number,
        h = vertices[i + 2] as number;
      if (Math.abs(u - 3.64) >= 0.232 || Math.abs(s) > 4)
        throw new Error('Outside collecting race');
      const depth = h - (0.04 - 0.07 * s);
      min = Math.min(min, depth);
      max = Math.max(max, depth);
    }
    expect(min).toBeGreaterThan(completed ? 0.22 : 0.144);
    expect(max).toBeLessThan(completed ? 0.24 : 0.16);
  },
);
