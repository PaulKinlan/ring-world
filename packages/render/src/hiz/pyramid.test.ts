import { describe, expect, it } from 'vitest';
import { mat4, viewProjection } from '../frame/camera.ts';
import {
  computeHiZMipCount,
  HIZ_OCCLUSION_WGSL,
  HIZ_PYRAMID_WGSL,
  hizMipExtent,
  isReversedZAabbOccluded,
  type ProjectedAabbRect,
  projectAabbToScreenRect,
  reduceMinReversedZCpu,
  sampleCpuHiZMin,
  selectHiZMipLevel,
} from './index.ts';

describe('Hi-Z conservative min pyramid math', () => {
  it('computes exact half-res-to-1x1 mip counts and extents for even and odd targets', () => {
    expect(computeHiZMipCount(1920, 1080)).toBe(10); // 960x540 -> ... -> 1x1
    expect(hizMipExtent(1920, 1080, 0)).toEqual([960, 540]);
    expect(hizMipExtent(1920, 1080, 9)).toEqual([1, 1]);

    expect(computeHiZMipCount(13, 7)).toBe(3); // 6x3 -> 3x1 -> 1x1
    expect(hizMipExtent(13, 7, 0)).toEqual([6, 3]);
    expect(hizMipExtent(13, 7, 1)).toEqual([3, 1]);
    expect(hizMipExtent(13, 7, 2)).toEqual([1, 1]);
  });

  it('never leaks false occlusion across odd dimensions via 3x3 border conservation', () => {
    // 5x5 source filled with near depth 0.8 EXCEPT far pixel 0.05 at x=2 (middle odd column) or x=4 (right border).
    for (const holeX of [0, 2, 4]) {
      for (const holeY of [0, 2, 4]) {
        const src = new Float32Array(25).fill(0.8);
        src[holeY * 5 + holeX] = 0.05;
        const m0 = reduceMinReversedZCpu(src, 5, 5);
        expect(m0.width).toBe(2);
        expect(m0.height).toBe(2);
        const m1 = reduceMinReversedZCpu(m0.dst, m0.width, m0.height);
        expect(m1.width).toBe(1);
        expect(m1.height).toBe(1);
        expect(m1.dst[0]).toBeCloseTo(0.05, 6);

        // Any continuous UV footprint overlapping the hole texel must sample 0.05 (never 0.8!)
        const rect: ProjectedAabbRect = {
          uMin: (holeX + 0.1) / 5,
          uMax: (holeX + 0.9) / 5,
          vMin: (holeY + 0.1) / 5,
          vMax: (holeY + 0.9) / 5,
          zBoxMax: 0.2,
          forceVisible: false,
        };
        const minSample = sampleCpuHiZMin([m0, m1], rect);
        expect(minSample).toBeCloseTo(0.05, 6);
        expect(isReversedZAabbOccluded(0.2, minSample)).toBe(false);
      }
    }
  });

  it('matches conservative reversed-Z AABB occlusion rules (hidden, visible, grazing, sky, near-plane)', () => {
    expect(isReversedZAabbOccluded(0.0, 0.0)).toBe(false); // sky never occludes
    expect(isReversedZAabbOccluded(0.2, 0.0)).toBe(false);
    expect(isReversedZAabbOccluded(0.4, 0.4)).toBe(false); // grazing/coplanar not culled
    expect(isReversedZAabbOccluded(0.45, 0.4)).toBe(false); // closer than occluder
    expect(isReversedZAabbOccluded(0.35, 0.4)).toBe(true); // strictly behind occluder
    expect(isReversedZAabbOccluded(0.399, 0.4, 0.002)).toBe(false); // within bias epsilon

    const m = mat4();
    // Arcward camera at origin: yaw=0, pitch=0 looks along +x (+s), right is +y (+u), up is +z (+r)
    viewProjection(0, 0, Math.PI / 3, 16 / 9, m);

    // Box straddling near plane or enclosing camera -> forceVisible = true
    const nearBox = projectAabbToScreenRect(-1, -1, -1, 2, 1, 1, m);
    expect(nearBox.forceVisible).toBe(true);

    // Distant box well inside view frustum
    const farBox = projectAabbToScreenRect(40, -2, -2, 44, 2, 2, m);
    expect(farBox.forceVisible).toBe(false);
    expect(farBox.uMin).toBeGreaterThanOrEqual(0);
    expect(farBox.uMax).toBeLessThanOrEqual(1);
    expect(farBox.zBoxMax).toBeGreaterThan(0);
    expect(farBox.zBoxMax).toBeLessThan(0.5);

    const mip = selectHiZMipLevel(farBox.uMin, farBox.vMin, farBox.uMax, farBox.vMax, 960, 540, 10);
    expect(mip).toBeGreaterThanOrEqual(0);
    expect(mip).toBeLessThan(10);
  });

  it('exports valid WGSL snippets and base compute kernels', () => {
    expect(HIZ_PYRAMID_WGSL).toContain('fn csHiZFromDepth');
    expect(HIZ_PYRAMID_WGSL).toContain('fn csHiZDownsample');
    expect(HIZ_OCCLUSION_WGSL).toContain('fn isAabbOccludedByHiZ');
  });
});
