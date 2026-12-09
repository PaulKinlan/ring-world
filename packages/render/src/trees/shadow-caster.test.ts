import { describe, expect, it } from 'vitest';
import { createCascadeFrame } from '../shadows/cascades.ts';
import {
  MAX_TREE_SHADOW_CASCADES,
  SHADOW_CASCADE_MAX_INSTANCES,
  SHADOW_CASCADE_MAX_RANK,
  SHADOW_MIN_BOUND_TEXELS,
  TREE_SHADOW_CULL_SHADER_WGSL,
  TREE_SHADOW_DRAW_SHADER_WGSL,
  tileCascadeOverlapMask,
  treeShadowReachM,
} from './shadow-caster.ts';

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

  it('bounds tree shadow upstream reach and per-cascade budgets for grazing dawn sun (#1198)', () => {
    // At night / non-finite sun elevation, reach is 0.
    expect(treeShadowReachM(0)).toBe(0);
    expect(treeShadowReachM(-0.2)).toBe(0);
    expect(treeShadowReachM(Number.NaN)).toBe(0);
    // High sun stays compact (64 m); low dawn sun expands up to 240 m (not 1000 m mountain reach).
    expect(treeShadowReachM(1.0)).toBe(64);
    expect(treeShadowReachM(Math.SQRT1_2)).toBe(64);
    expect(treeShadowReachM(0.2)).toBeCloseTo(180, 6);
    expect(treeShadowReachM(0.05)).toBe(240);

    // Cascade 3 tree shadows are disabled; Cascades 0..2 tighten rank & instance caps monotonically.
    expect(MAX_TREE_SHADOW_CASCADES).toBe(3);
    expect(SHADOW_CASCADE_MAX_RANK[0]).toBe(1.0);
    expect(SHADOW_CASCADE_MAX_RANK[1]).toBeLessThan(SHADOW_CASCADE_MAX_RANK[0]);
    expect(SHADOW_CASCADE_MAX_RANK[2]).toBeLessThan(SHADOW_CASCADE_MAX_RANK[1]);
    expect(SHADOW_CASCADE_MAX_RANK[3]).toBe(0);
    expect(SHADOW_CASCADE_MAX_INSTANCES[3]).toBe(0);
  });

  it('uses workgroup histogramming, sub-texel filtering, and precomputed vertex transforms (#1067)', () => {
    expect(SHADOW_MIN_BOUND_TEXELS[0]).toBe(0);
    expect(SHADOW_MIN_BOUND_TEXELS[1]).toBeGreaterThan(0);
    expect(SHADOW_MIN_BOUND_TEXELS[2]).toBeGreaterThan(0);
    expect(SHADOW_MIN_BOUND_TEXELS[3]).toBe(0);

    // Shadow cull shader uses LOD 1 whenever available and workgroup-local histogramming.
    expect(TREE_SHADOW_CULL_SHADER_WGSL).toContain('let useLod1 = vInfo.lods.w > 0u;');
    expect(TREE_SHADOW_CULL_SHADER_WGSL).toContain('var<workgroup> wgCounts');

    // Shadow depth vertex shader consumes precomputed cos/sin(yaw) and primary wind sway (no per-vertex trig).
    const vsBody = TREE_SHADOW_DRAW_SHADER_WGSL.slice(
      TREE_SHADOW_DRAW_SHADER_WGSL.indexOf('fn vsShadow'),
    );
    expect(vsBody).toContain('inst.yawAndSway');
    expect(vsBody).not.toContain('cos(');
    expect(vsBody).not.toContain('sin(');
  });
});
