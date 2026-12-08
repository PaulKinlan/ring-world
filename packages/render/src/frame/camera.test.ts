import { describe, expect, it } from 'vitest';
import { invert, mat4, NEAR_M, transform, viewProjection } from './camera.ts';

const out = new Float64Array(4);
function project(m: Float64Array, x: number, y: number, z: number): [number, number, number] {
  transform(m, x, y, z, 1, out);
  const w = out[3] as number;
  return [(out[0] as number) / w, (out[1] as number) / w, (out[2] as number) / w];
}

describe('viewProjection', () => {
  const m = viewProjection(0, 0, Math.PI / 2, 1, mat4());

  it('looks along +s at yaw 0 and puts the near plane at depth 1, infinity at 0 (reversed Z)', () => {
    const [x, y, z] = project(m, NEAR_M, 0, 0);
    expect(x).toBeCloseTo(0, 9);
    expect(y).toBeCloseTo(0, 9);
    expect(z).toBeCloseTo(1, 9);
    expect(project(m, 1e9, 0, 0)[2]).toBeLessThan(1e-9);
    expect(project(m, 10, 0, 0)[2]).toBeCloseTo(NEAR_M / 10, 9);
  });

  it('has +u on the right of the screen and up on top (pointer right turns toward +u)', () => {
    expect(project(m, 10, 5, 0)[0]).toBeGreaterThan(0);
    expect(project(m, 10, 0, 5)[1]).toBeGreaterThan(0);
  });

  it('turns toward +u as yaw grows and up as pitch grows', () => {
    const turned = viewProjection(Math.PI / 2, 0, Math.PI / 2, 1, mat4());
    const c = project(turned, 0, 10, 0);
    expect(c[0]).toBeCloseTo(0, 9);
    expect(c[2]).toBeCloseTo(NEAR_M / 10, 9);
    // A little more yaw moves a point straight ahead to the left of the screen.
    const more = viewProjection(Math.PI / 2 + 0.1, 0, Math.PI / 2, 1, mat4());
    expect(project(more, 0, 10, 0)[0]).toBeLessThan(0);
    const up = viewProjection(0, 0.5, Math.PI / 2, 1, mat4());
    const p = project(up, 10 * Math.cos(0.5), 0, 10 * Math.sin(0.5));
    expect(p[0]).toBeCloseTo(0, 9);
    expect(p[1]).toBeCloseTo(0, 9);
  });

  it('inverts', () => {
    const v = viewProjection(1.1, -0.3, 1.2, 16 / 9, mat4());
    const inv = mat4();
    expect(invert(v, inv)).toBe(true);
    transform(v, 3, -2, 7, 1, out);
    const clip = [...out] as [number, number, number, number];
    transform(inv, clip[0], clip[1], clip[2], clip[3], out);
    expect(out[0]).toBeCloseTo(3, 9);
    expect(out[1]).toBeCloseTo(-2, 9);
    expect(out[2]).toBeCloseTo(7, 9);
    expect(out[3]).toBeCloseTo(1, 9);
  });

  it('guards non-finite and degenerate fovY, aspect, yaw, and pitch inputs', () => {
    const cases: [number, number, number, number][] = [
      [Number.NaN, 0, 1.2, 16 / 9],
      [0, Number.POSITIVE_INFINITY, 1.2, 16 / 9],
      [0, 0, 0, 16 / 9],
      [0, 0, Math.PI, 16 / 9],
      [0, 0, -1, 16 / 9],
      [0, 0, Number.NaN, 16 / 9],
      [0, 0, 1.2, 0],
      [0, 0, 1.2, -2],
      [0, 0, 1.2, Number.NaN],
      [0, 0, 1.2, Number.POSITIVE_INFINITY],
    ];
    for (const [yaw, pitch, fov, aspect] of cases) {
      const vp = viewProjection(yaw, pitch, fov, aspect, mat4());
      for (let i = 0; i < 16; i++) {
        expect(Number.isFinite(vp[i])).toBe(true);
      }
      const inv = mat4();
      expect(invert(vp, inv)).toBe(true);
      for (let i = 0; i < 16; i++) {
        expect(Number.isFinite(inv[i])).toBe(true);
      }
    }
  });
});
