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

  it('issues raw sceneColor, sceneDepth, and motionTex fetches before toWorkFast ALU in csResolve', () => {
    for (const src of [RESOLVE_COMPUTE_WGSL, RESOLVE_COMPUTE_F16_WGSL]) {
      // csResolve stores resolveAt(outCoord); the per-pixel body (shared with csResolveSeed) is there.
      expect(src).toContain('textureStore(historyOut, outCoord, resolveAt(outCoord));');
      const csBody = src.slice(src.indexOf('fn resolveAt('), src.indexOf('fn csResolve('));
      const colorIdx = csBody.indexOf('let rawC = textureLoad(sceneColor');
      const depthIdx = csBody.indexOf('var nearDepth = textureLoad(sceneDepth');
      const motionIdx = csBody.indexOf('textureLoad(motionTex');
      const workIdx = csBody.indexOf('let centre = toWorkFast(');
      const reprojectIdx = csBody.indexOf('reprojectFromMatrices(nearUv, nearDepth)');
      expect(colorIdx).toBeGreaterThan(-1);
      expect(depthIdx).toBeGreaterThan(colorIdx);
      expect(motionIdx).toBeGreaterThan(depthIdx);
      expect(workIdx).toBeGreaterThan(motionIdx);
      expect(reprojectIdx).toBeGreaterThan(workIdx);
    }
  });
});
