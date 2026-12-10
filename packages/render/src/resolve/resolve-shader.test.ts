import { describe, expect, it } from 'vitest';
import {
  RESOLVE_COMPUTE_F16_WGSL,
  RESOLVE_COMPUTE_WGSL,
  RESOLVE_F16_WGSL,
  RESOLVE_WGSL,
} from './pass.ts';

describe('resolve Metal 3 f16 working-space & register ordering (#736)', () => {
  it('routes bounded YCoCg and neighborhood stats through hf/hvec3 while keeping variance m2 in f32', () => {
    for (const src of [RESOLVE_WGSL, RESOLVE_F16_WGSL, RESOLVE_COMPUTE_F16_WGSL]) {
      expect(src).toContain('fn rgbToYCoCg(c: hvec3) -> hvec3');
      expect(src).toContain('fn yCoCgToRgb(c: hvec3) -> hvec3');
      expect(src).toContain('fn toWorkFast(c: vec3<f32>, expNow: f32, expInvKnee: f32) -> hvec3');
      expect(src).toContain('fn fromWork(c: hvec3, invExp: f32) -> vec3<f32>');
      expect(src).toContain('var lo = hvec3(hf(10000.0));');
      expect(src).toContain('var hi = hvec3(hf(-10000.0));');
      expect(src).toContain('m2: hvec3,');
      expect(src).not.toContain('let p = frame.prevViewProj;');
    }

    expect(RESOLVE_F16_WGSL).toContain('alias hvec3 = vec3<f16>;');
    expect(RESOLVE_COMPUTE_F16_WGSL).toContain('alias hvec3 = vec3<f16>;');
    expect(RESOLVE_COMPUTE_F16_WGSL).not.toContain('alias hvec3 = vec3<f32>;');
  });

  it('issues 7-tap sceneColor, 1x non-filtering depth textureGather, and motionTex before toWorkFast ALU in csResolve', () => {
    for (const src of [RESOLVE_COMPUTE_WGSL, RESOLVE_COMPUTE_F16_WGSL]) {
      const csStart = src.indexOf('fn csResolve(');
      const upscaleStart = src.indexOf('fn csUpscale(');
      expect(csStart).toBeGreaterThan(-1);
      expect(upscaleStart).toBeGreaterThan(csStart);
      const csBody = src.slice(csStart, upscaleStart);

      const colorIdx = csBody.indexOf('let rawC = textureLoad(sceneColor');
      const depthIdx = csBody.indexOf('let dQuad = textureGather(sceneDepth, depthSampler');
      const motionIdx = csBody.indexOf('textureLoad(motionTex');
      const workIdx = csBody.indexOf('let centre = toWorkFast(');
      const reprojectIdx = csBody.indexOf('reprojectFromMatrices(nearUv, nearDepth)');
      expect(colorIdx).toBeGreaterThan(-1);
      expect(depthIdx).toBeGreaterThan(colorIdx);
      expect(motionIdx).toBeGreaterThan(depthIdx);
      expect(workIdx).toBeGreaterThan(motionIdx);
      expect(reprojectIdx).toBeGreaterThan(workIdx);

      // 7-tap checkerboard neighborhood stays intact for diagonal TAA stability.
      expect(csBody).toContain('rawD0');
      expect(csBody).toContain('rawD1');
      expect(csBody).toContain('let m1 = sum1 * hf(9.0 / 7.0);');
      expect(csBody).toContain('let m2 = sum2 * hf(9.0 / 7.0);');

      // 1x textureGather 2x2 depth dilation replaces 5x textureLoad(sceneDepth) via non-filtering @binding(8).
      expect(src).toContain('@group(0) @binding(8) var depthSampler: sampler;');
      expect(csBody).not.toContain('textureLoad(sceneDepth');
      expect(csBody.match(/textureGather\(sceneDepth, depthSampler/g)?.length).toBe(1);

      // Tuned low-contrast Catmull-Rom bypass preserves sharp edges while skipping cubic on smooth regions.
      expect(src).toContain('let flatCutoff = hf(max(0.1, 0.08 * f32(centre.x)));');
    }
  });
});

describe('resolve 2x2 depth textureGather mathematical invariants (#4722)', () => {
  it('2x2 depth textureGather quad always contains the rounded input texel and samples at exact texel midpoints', () => {
    for (const dim of [1, 2, 17, 2429]) {
      const inv = 1 / dim;
      for (let i = -4; i <= dim * 4 + 4; i++) {
        const inPos = i * 0.25;
        const texel = Math.min(Math.max(Math.floor(inPos), 0), dim - 1);
        const g0 = Math.floor(inPos - 0.5);
        const gx0 = Math.min(Math.max(g0, 0), dim - 1);
        const gx1 = Math.min(Math.max(g0 + 1, 0), dim - 1);
        expect(texel === gx0 || texel === gx1).toBe(true);

        // WGSL textureGather floor(u * dim - 0.5) at gatherUv = (g0 + 1) / dim lands at g0 + 0.5.
        const gatherCoord = (g0 + 1) * inv * dim - 0.5;
        expect(Math.abs(gatherCoord - (g0 + 0.5))).toBeLessThan(1e-5);
        expect(Math.floor(gatherCoord)).toBe(g0);
      }
    }
  });
});
