import { describe, expect, it } from 'vitest';
import { enabled } from '../../workbench/density-patch/options.ts';
import { meshDensityChunk } from '../digging/surface-nets.ts';
import { field, quantiles, splats } from './patch.ts';

describe('density patch', () => {
  it('requires explicit opt-in and respects a veto', () => {
    expect(enabled('')).toBe(false);
    expect(enabled('?flags=density-patch-extra')).toBe(false);
    expect(enabled('?flags=other,density-patch')).toBe(true);
    expect(enabled('?flags=density-patch,no-density-patch')).toBe(false);
  });
  it('cuts through the ridge but keeps a one-cell rib', () => {
    const sample = (cut: boolean, s: number, u: number, h: number) =>
      field(cut, 1).sdf[((h + 2) * 36 + u + 2) * 36 + s + 2] ?? NaN;
    expect(sample(false, 16, 16, 9)).toBeGreaterThan(0);
    for (let s = 0; s <= 32; s++) expect(sample(true, s, 16, 9)).toBeLessThan(0);
    expect([24, 25, 26].map((u) => sample(true, 16, u, 21) > 0)).toEqual([false, true, false]);
  });
  it('emits one oriented sample for each Surface Nets crossing including the apron', () => {
    for (const step of [1, 2] as const)
      for (const cut of [false, true]) {
        const input = field(cut, step);
        const mesh = meshDensityChunk(input);
        const points = splats(input);
        expect(mesh.vertexCount).toBeGreaterThan(200);
        expect(points.length).toBe(mesh.vertexCount * 6);
        let worst = 0;
        for (let i = 0; i < mesh.vertexCount; i++)
          for (let j = 0; j < 3; j++)
            worst = Math.max(
              worst,
              Math.abs((mesh.positions[i * 3 + j] ?? NaN) - (points[i * 6 + j] ?? NaN)),
            );
        expect(worst).toBeLessThan(0.001);
      }
  });
  it('reports nearest ranks without filling missing timestamps with zero', () => {
    expect(quantiles([])).toBeNull();
    expect(quantiles(Array.from({ length: 100 }, (_, i) => 100 - i))).toEqual([50, 95]);
  });
});
