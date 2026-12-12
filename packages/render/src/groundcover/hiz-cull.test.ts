import { describe, expect, it, vi } from 'vitest';
import {
  isReversedZAabbOccluded,
  projectAabbToScreenRect,
  reduceMinReversedZCpu,
  sampleCpuHiZMin,
} from '../hiz/index.ts';
import {
  buildGroundCoverScatterShaderWgsl,
  computeGroundCoverCamRelCenter,
  computeGroundCoverClumpAabb,
  computeGroundCoverRockAabb,
  createFallbackHiZTexture,
  packGroundCoverHiZConfig,
} from './hiz-cull.ts';

function buildMat4Perspective(fovY: number, aspect: number, near: number): Float32Array {
  // Reversed-Z infinite far projection matching camera.ts (Z-up, +X forward, +Y left/right -> RH clip)
  const f = 1 / Math.tan(fovY * 0.5);
  const out = new Float32Array(16);
  // Map camera +X forward, -Y right, +Z up into clip (x right, y up, z near..0, w = +X)
  out[1 * 4 + 0] = -f / aspect; // Y -> clip.x
  out[2 * 4 + 1] = f; // Z -> clip.y
  out[3 * 4 + 2] = near; // 1 -> clip.z (reversed-Z infinite far)
  out[0 * 4 + 3] = 1; // X -> clip.w
  return out;
}

describe('GroundCover Hi-Z occlusion helpers (#5376, #5374)', () => {
  it('composes Hi-Z WGSL hook and binding(10) across f32, f16, and subgroup scatter variants', () => {
    for (const [f16, sg] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      const code = buildGroundCoverScatterShaderWgsl(f16, sg);
      expect(code).toContain('isAabbOccludedByHiZ');
      expect(code).toContain('boxOccludedByHiZ');
      expect(code).toContain('clumpOccludedByHiZ');
      expect(code).toContain('@group(0) @binding(10) var hizTex: texture_2d<f32>;');
      if (f16) expect(code).toContain('enable f16;');
      if (sg) expect(code).toContain('enable subgroups;');
    }
  });

  it('produces strictly conservative camera-relative AABBs enclosing ring curvature, slope, and wind sway', () => {
    const center = computeGroundCoverCamRelCenter(40, 2, 0, -2, 1000);
    // 40 m along ring with R = 1000 m drops outward slightly along +Z (~theta^2 * R / 2 = 0.8 m)
    expect(center[0]).toBeCloseTo(40, 0);
    expect(center[1]).toBe(2);
    expect(center[2]).toBeGreaterThan(-2);

    const aabb = computeGroundCoverClumpAabb(40, 2, 0, -2, 0.8, 0.5, 1000);
    // Horizontal pad encloses radial spread + wind sway + slope
    expect(aabb[3] - center[0]).toBeGreaterThanOrEqual(0.45 + 0.75 * 0.8 + 0.5 * 0.35 - 1e-6);
    expect(center[0] - aabb[0]).toBe(aabb[3] - center[0]);
    // Upward pad encloses full clump height + margin
    expect(aabb[5] - center[2]).toBeGreaterThanOrEqual(0.8 * 1.25 + 0.35 - 1e-6);

    const rockAabb = computeGroundCoverRockAabb(25, -3, 1, -1, 0.9, 1000);
    const [rcx, , rcz] = computeGroundCoverCamRelCenter(25, -3, 1, -1, 1000);
    expect(rockAabb[3] - rcx).toBeCloseTo(0.9 * 1.6 + 0.25, 5);
    expect(rockAabb[5] - rcz).toBeCloseTo(0.9 * 1.6 + 0.25, 5);
  });

  it('packs hizConfig mode, dimensions, and fallback sky texture cleanly', () => {
    const out = new Float32Array(4);
    packGroundCoverHiZConfig(out, 0, false, false, 320, 180, 9);
    expect(Array.from(out)).toEqual([0, 1, 1, 0]);

    packGroundCoverHiZConfig(out, 0, true, false, 320, 180, 9);
    expect(Array.from(out)).toEqual([1, 320, 180, 9]);

    packGroundCoverHiZConfig(out, 0, true, true, 320, 180, 9);
    expect(Array.from(out)).toEqual([2, 320, 180, 9]);

    const tex = {
      createView: vi.fn(() => 'view' as unknown as GPUTextureView),
    } as unknown as GPUTexture;
    const writeTexture = vi.fn();
    const createTexture = vi.fn(() => tex);
    const device = { createTexture, queue: { writeTexture } } as unknown as GPUDevice;
    const fb = createFallbackHiZTexture(device);
    expect(fb.texture).toBe(tex);
    expect(createTexture).toHaveBeenCalledWith(
      expect.objectContaining({ size: [1, 1], format: 'r32float' }),
    );
    expect(writeTexture).toHaveBeenCalledTimes(1);
    const written = writeTexture.mock.calls[0]?.[1] as Float32Array;
    expect(written[0]).toBe(0);
  });

  it('culls clumps behind an occluding ridge while keeping foreground and near-plane clumps visible', () => {
    const vp = buildMat4Perspective(Math.PI / 3, 16 / 9, 0.2);
    // Simulated 16x16 depth buffer: full wall occluder at X = 12 m (reversed-Z depth = 0.2 / 12 = 0.01667)
    const wallW = 16;
    const wallH = 16;
    const wallDepth = new Float32Array(wallW * wallH).fill(0.2 / 12);
    const m0 = reduceMinReversedZCpu(wallDepth, wallW, wallH);
    const m1 = reduceMinReversedZCpu(m0.dst, m0.width, m0.height);
    const mips = [m0, m1];

    // Clump behind the 12 m ridge (X = 28 m, depth = 0.2 / 28 = 0.0071 < 0.01667) -> OCCLUDED
    const behind = computeGroundCoverClumpAabb(28, 0, 0, -1.8, 0.5, 0, 1000);
    const behindRect = projectAabbToScreenRect(...behind, vp);
    expect(behindRect.forceVisible).toBe(false);
    expect(
      isReversedZAabbOccluded(behindRect.zBoxMax, sampleCpuHiZMin(mips, behindRect), 5e-4),
    ).toBe(true);

    // Foreground clump in front of ridge (X = 6 m, depth = 0.2 / 6 = 0.0333 > 0.01667) -> VISIBLE
    const front = computeGroundCoverClumpAabb(6, 0, 0, -1.8, 0.5, 0, 1000);
    const frontRect = projectAabbToScreenRect(...front, vp);
    expect(isReversedZAabbOccluded(frontRect.zBoxMax, sampleCpuHiZMin(mips, frontRect), 5e-4)).toBe(
      false,
    );

    // Near-plane straddling clump (X = 0.5 m) -> forced VISIBLE
    const near = computeGroundCoverClumpAabb(0.5, 0, 0, -1.8, 0.5, 0, 1000);
    const nearRect = projectAabbToScreenRect(...near, vp);
    expect(nearRect.forceVisible).toBe(true);
    expect(isReversedZAabbOccluded(nearRect.zBoxMax, sampleCpuHiZMin(mips, nearRect), 5e-4)).toBe(
      false,
    );
  });
});
