import { describe, expect, it } from 'vitest';
import { createCascadeFrame } from '../shadows/cascades.ts';
import { tileCascadeOverlapMask } from './shadow-caster.ts';

describe('TreeShadowCaster tileCascadeOverlapMask (#1067)', () => {
  function makeCascades() {
    const f = createCascadeFrame();
    f.count = 2;
    f.sun[0] = Math.SQRT1_2; // +s
    f.sun[1] = 0;
    f.sun[2] = Math.SQRT1_2; // +z (45 deg elevation)
    // Cascade 0: sphere at (30, 0, 0), radius 40 m
    f.sphere[0] = 30;
    f.sphere[1] = 0;
    f.sphere[2] = 0;
    f.sphere[3] = 40;
    // Cascade 1: sphere at (180, 0, 0), radius 200 m
    f.sphere[4] = 180;
    f.sphere[5] = 0;
    f.sphere[6] = 0;
    f.sphere[7] = 200;
    return f;
  }

  it('includes tiles overlapping cascade spheres and tiles behind the camera on the star ray', () => {
    const cascades = makeCascades();
    // Directly inside cascade 0 and cascade 1.
    expect(tileCascadeOverlapMask(30, 0, 0, 10, cascades)).toBe(0b11);
    // Offset along +sun (towards the star) from cascade 0 center by 200 m: still projects onto cascade 0!
    const distSun = 200;
    const tx = 30 + distSun * Math.SQRT1_2;
    const tz = 0 + distSun * Math.SQRT1_2;
    expect(tileCascadeOverlapMask(tx, 0, tz, 10, cascades) & 0b01).toBe(0b01);

    // Camera-behind tree at (-120, 0, 0) casting into cascade 0 when sun comes from -s:
    cascades.sun[0] = -Math.SQRT1_2;
    const bx = 30 - 150 * Math.SQRT1_2;
    const bz = 0 + 150 * Math.SQRT1_2;
    expect(tileCascadeOverlapMask(bx, 0, bz, 20, cascades) & 0b01).toBe(0b01);
  });

  it('rejects tiles outside the perpendicular sun cylinder, behind the sphere away from the star, or at night', () => {
    const cascades = makeCascades();
    // Far perpendicular in +u: misses both cascade 0 (r=40) and cascade 1 (r=200).
    expect(tileCascadeOverlapMask(30, 500, 0, 20, cascades)).toBe(0);
    // Far away from the star (negative projection past -rSum).
    expect(tileCascadeOverlapMask(-400, 0, -400, 20, cascades)).toBe(0);
    // Below horizon star returns 0.
    cascades.sun[2] = -0.1;
    expect(tileCascadeOverlapMask(30, 0, 0, 20, cascades)).toBe(0);
    // Zero active cascades returns 0.
    cascades.sun[2] = 1;
    cascades.count = 0;
    expect(tileCascadeOverlapMask(30, 0, 0, 20, cascades)).toBe(0);
  });
});
