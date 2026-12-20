import { describe, expect, it } from 'vitest';
import {
  applyJitter,
  buildPrevViewProj,
  invert,
  mat4,
  NEAR_M,
  transform,
  viewProjection,
} from './camera.ts';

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

  it('guards invert reciprocal overflow, non-finite jitter, and buildPrevViewProj extremes (#2043)', () => {
    // Subnormal determinant where det !== 0 but 1 / det overflows to Infinity.
    const subnormal = mat4();
    subnormal[0] = 1e-80;
    subnormal[5] = 1e-80;
    subnormal[10] = 1e-80;
    subnormal[15] = 1e-80;
    const inv = mat4();
    inv.fill(42);
    expect(invert(subnormal, inv)).toBe(false);
    // Output must remain untouched when inversion fails.
    expect(Array.from(inv)).toEqual(new Array(16).fill(42));

    // Matrix where det = 1e-10 and 1/det = 1e10 are finite, but inv[0] = 1 / 1e-310 overflows to Infinity.
    const overflowCofactor = mat4();
    overflowCofactor[0] = 1e-310;
    overflowCofactor[5] = 1e100;
    overflowCofactor[10] = 1e100;
    overflowCofactor[15] = 1e100;
    expect(invert(overflowCofactor, inv)).toBe(false);
    expect(Array.from(inv)).toEqual(new Array(16).fill(42));

    // Non-finite jitter falls back to 0 without poisoning projection entries.
    const vp = viewProjection(0.3, -0.1, 1.2, 16 / 9, mat4());
    const jittered = applyJitter(vp, Number.NaN, Number.POSITIVE_INFINITY, mat4());
    expect(Array.from(jittered)).toEqual(Array.from(vp));

    // Non-finite translation/curH and overflowing dTheta = dx / ringRadiusM stay finite.
    const prev = buildPrevViewProj(
      vp,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      mat4(),
      1000,
      Number.NaN,
    );
    expect(Array.from(prev)).toEqual(Array.from(vp));

    const prevOverflowTheta = buildPrevViewProj(vp, 1e308, 0, 0, mat4(), 1, 0);
    for (let i = 0; i < 16; i++) {
      expect(Number.isFinite(prevOverflowTheta[i])).toBe(true);
    }
  });

  it('applies subtle bank roll around forward look axis while staying invertible and guarding non-finite roll (#6897)', () => {
    const level = viewProjection(0, 0, Math.PI / 2, 1, mat4());
    const explicitZero = viewProjection(0, 0, Math.PI / 2, 1, mat4(), 0);
    expect(Array.from(explicitZero)).toEqual(Array.from(level));

    const rolled = viewProjection(0, 0, Math.PI / 2, 1, mat4(), 0.15);
    // Positive roll (bank right): right-horizon point rises on screen (+y), zenith shifts left (-x).
    const rightHorizon = project(rolled, 10, 5, 0);
    expect(rightHorizon[1]).toBeGreaterThan(0.05);
    const zenith = project(rolled, 10, 0, 5);
    expect(zenith[0]).toBeLessThan(-0.05);
    // Center look ray stays fixed at NDC (0, 0).
    const center = project(rolled, 10, 0, 0);
    expect(center[0]).toBeCloseTo(0, 9);
    expect(center[1]).toBeCloseTo(0, 9);

    const inv = mat4();
    expect(invert(rolled, inv)).toBe(true);
    transform(rolled, 4, -2, 3, 1, out);
    const clip = [...out] as [number, number, number, number];
    transform(inv, clip[0], clip[1], clip[2], clip[3], out);
    expect(out[0]).toBeCloseTo(4, 9);
    expect(out[1]).toBeCloseTo(-2, 9);
    expect(out[2]).toBeCloseTo(3, 9);

    // Non-finite roll falls back cleanly to level.
    const nanRoll = viewProjection(0, 0, Math.PI / 2, 1, mat4(), Number.NaN);
    expect(Array.from(nanRoll)).toEqual(Array.from(level));
  });
});
