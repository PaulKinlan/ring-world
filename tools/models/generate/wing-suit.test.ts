import { expect, it } from 'vitest';
import { buildWingSuit } from './wing-suit.ts';

it('keeps the grounded Explorer and both wings separate across the shader hinge cut', () => {
  const { mesh } = buildWingSuit();
  const xs = mesh.positions.filter((_, i) => i % 3 === 0);
  const ys = mesh.positions.filter((_, i) => i % 3 === 1);
  expect(Math.min(...ys)).toBeCloseTo(0, 3);
  expect(Math.max(...ys)).toBeCloseTo(1.81, 1);
  expect(Math.max(...xs)).toBeCloseTo(4.25, 1);
  expect(Math.min(...xs)).toBeCloseTo(-4.25, 1);
  const groups = new Set<number>();
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const group = new Set(
      Array.from(mesh.indices.subarray(i, i + 3), (v) => {
        const x = xs[v] ?? NaN;
        return Math.abs(x) > 0.35 ? Math.sign(x) : 0;
      }),
    );
    if (group.size !== 1) throw new Error(`straddled hinge at ${i}`);
    groups.add([...group][0] ?? NaN);
  }
  expect(groups).toEqual(new Set([-1, 0, 1]));
});
