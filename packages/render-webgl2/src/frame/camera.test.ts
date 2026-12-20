import { describe, expect, it } from 'vitest';
import { WebGl2Budgets } from '../context/contract-mirror.ts';
import { webgl2Invert, webgl2Mat4, webgl2Transform, webgl2ViewProjection } from './camera.ts';

function at(arr: Float64Array, i: number): number {
  return arr[i] ?? Number.NaN;
}

describe('webgl2ViewProjection (standard-Z NDC [-1, 1])', () => {
  it('maps nearM to NDC Z = -1, farM to NDC Z = +1, and keeps center on (0, 0)', () => {
    const vp = webgl2Mat4();
    webgl2ViewProjection(0, 0, Math.PI / 2, 16 / 9, WebGl2Budgets.nearM, WebGl2Budgets.farM, vp);
    const clip = new Float64Array(4);

    // Point on near plane straight ahead (+s = +x)
    webgl2Transform(vp, WebGl2Budgets.nearM, 0, 0, 1, clip);
    expect(at(clip, 0) / at(clip, 3)).toBeCloseTo(0, 10);
    expect(at(clip, 1) / at(clip, 3)).toBeCloseTo(0, 10);
    expect(at(clip, 2) / at(clip, 3)).toBeCloseTo(-1, 10);

    // Point on far plane straight ahead (+s = +x)
    webgl2Transform(vp, WebGl2Budgets.farM, 0, 0, 1, clip);
    expect(at(clip, 0) / at(clip, 3)).toBeCloseTo(0, 10);
    expect(at(clip, 1) / at(clip, 3)).toBeCloseTo(0, 10);
    expect(at(clip, 2) / at(clip, 3)).toBeCloseTo(1, 10);

    // Depth is strictly increasing from near to far for standard-Z LEQUAL testing.
    webgl2Transform(vp, 10, 0, 0, 1, clip);
    const zNear = at(clip, 2) / at(clip, 3);
    webgl2Transform(vp, 1000, 0, 0, 1, clip);
    const zFar = at(clip, 2) / at(clip, 3);
    expect(zNear).toBeGreaterThan(-1);
    expect(zFar).toBeLessThan(1);
    expect(zNear).toBeLessThan(zFar);
  });

  it('matches @arcward/render handedness (+u is right when yaw = 0, +h is up)', () => {
    const vp = webgl2Mat4();
    webgl2ViewProjection(0, 0, Math.PI / 2, 1, 0.25, 65_536, vp);
    const clip = new Float64Array(4);

    // +u (+y) maps to +X NDC (right side of screen)
    webgl2Transform(vp, 10, 10, 0, 1, clip);
    expect(at(clip, 0) / at(clip, 3)).toBeCloseTo(1, 10);
    expect(at(clip, 1) / at(clip, 3)).toBeCloseTo(0, 10);

    // +h (+z) maps to +Y NDC (top of screen)
    webgl2Transform(vp, 10, 0, 10, 1, clip);
    expect(at(clip, 0) / at(clip, 3)).toBeCloseTo(0, 10);
    expect(at(clip, 1) / at(clip, 3)).toBeCloseTo(1, 10);

    // yaw = +PI/2 turns right toward +u (+y), so +u is straight ahead and -s (-x) is right
    webgl2ViewProjection(Math.PI / 2, 0, Math.PI / 2, 1, 0.25, 65_536, vp);
    webgl2Transform(vp, 0, 10, 0, 1, clip);
    expect(at(clip, 0) / at(clip, 3)).toBeCloseTo(0, 10);
    expect(at(clip, 1) / at(clip, 3)).toBeCloseTo(0, 10);
    expect(at(clip, 3)).toBeCloseTo(10, 10);
  });

  it('inverts cleanly and sanitizes non-finite inputs', () => {
    const vp = webgl2ViewProjection(0.4, -0.2, 1.1, 1.5, 0.25, 65_536, webgl2Mat4());
    const inv = webgl2Mat4();
    expect(webgl2Invert(vp, inv)).toBe(true);

    // Round-trip a camera-relative point through VP and invVP.
    const clip = webgl2Transform(vp, 12, -3, 4, 1, new Float64Array(4));
    const back = webgl2Transform(
      inv,
      at(clip, 0),
      at(clip, 1),
      at(clip, 2),
      at(clip, 3),
      new Float64Array(4),
    );
    expect(at(back, 0) / at(back, 3)).toBeCloseTo(12, 6);
    expect(at(back, 1) / at(back, 3)).toBeCloseTo(-3, 6);
    expect(at(back, 2) / at(back, 3)).toBeCloseTo(4, 6);

    const safe = webgl2ViewProjection(Number.NaN, Number.POSITIVE_INFINITY, 0, -2, -1, 0);
    for (let i = 0; i < 16; i++) {
      expect(Number.isFinite(safe[i])).toBe(true);
    }
  });
});
