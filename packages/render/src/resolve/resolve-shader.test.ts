import { describe, expect, it } from 'vitest';
import {
  RESOLVE_COMPUTE_F16_WGSL,
  RESOLVE_COMPUTE_WGSL,
  RESOLVE_F16_WGSL,
  RESOLVE_SEED_F16_WGSL,
  RESOLVE_SEED_WGSL,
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
      const csBody = src.slice(src.indexOf('fn resolveAt('));
      expect(src).toContain('textureStore(historyOut, outCoord, resolveAt(outCoord));');
      const colorIdx = csBody.indexOf('let rawC = textureLoad(sceneColor');
      const depthIdx = csBody.indexOf('let dg = textureGather(sceneDepth');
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

  it('uses 1-tap hardware textureGather(sceneDepth, depthSampler), 2-op sane(), Keys identity, and single-scale mean (#4798, #4722)', () => {
    for (const src of [
      RESOLVE_WGSL,
      RESOLVE_F16_WGSL,
      RESOLVE_COMPUTE_WGSL,
      RESOLVE_COMPUTE_F16_WGSL,
    ]) {
      const code = src.replace(/\/\/[^\n]*/g, '');
      expect(code).toContain('@group(0) @binding(10) var depthSampler: sampler;');
      expect(code).toContain('textureGather(sceneDepth, depthSampler,');
      expect(code).not.toContain('textureLoad(sceneDepth');
      expect(code).toContain(
        'min(select(vec3<f32>(0.0), c, c >= vec3<f32>(0.0)), vec3<f32>(MAX_RADIANCE))',
      );
      expect(code).toContain('let wsum = w12.x + w12.y - wc;');
      expect(code).toContain(
        'exp2((-1.44269504 * falloff) * dot(distanceOutputPx, distanceOutputPx))',
      );
    }
    for (const src of [RESOLVE_COMPUTE_WGSL, RESOLVE_COMPUTE_F16_WGSL]) {
      expect(src).toContain('let invN = select(hf(1.0 / 7.0), hf(1.0 / 5.0), R_LOW_QUALITY);');
      expect(src).toContain('let m1 = sum1 * invN;');
      expect(src).toContain('let m2 = sum2 * invN;');
    }
  });

  it('specializes R_HAS_REACTIVE and R_LOW_QUALITY, skips sky motionTex loads, and guards flat-region soft bilinear fetch (#4722, #5838)', () => {
    for (const src of [RESOLVE_COMPUTE_WGSL, RESOLVE_COMPUTE_F16_WGSL]) {
      const csBody = src.slice(src.indexOf('fn resolveAt('));
      expect(src).toContain('override R_HAS_REACTIVE: bool = true;');
      expect(src).toContain('override R_LOW_QUALITY: bool = false;');
      expect(csBody).toContain('if (!(R_USE_SPEC && R_SCALE_ONE)) {');
      expect(csBody).toContain('if (!R_LOW_QUALITY) {');
      expect(csBody).toContain('toWorkFast(rawL');
      expect(src).toContain('if (R_LOW_QUALITY) {\n      h = textureSampleLevel(');
      expect(src).toContain('if (R_LOW_QUALITY) {\n      soft = m1;');
      expect(src).toContain('soft = m1;');
      expect(csBody).toContain('if (nearDepth > 0.0) {');
      expect(csBody).toContain('if (R_HAS_REACTIVE) {');
      expect(src).toContain('let useReactive = R_HAS_REACTIVE && reactive > 0.001;');
      expect(src).toContain(
        'alpha - fromSample > hf(0.03) && max(spread.x, max(spread.y, spread.z)) >= hf(0.02)',
      );
      expect(src).toContain('else if (R_USE_SPEC && R_SCALE_ONE) {\n      soft = m1;');
      const reprojectIdx = csBody.indexOf('reprojectFromMatrices(nearUv, nearDepth)');
      const uvIdx = csBody.indexOf('let uv = (vec2<f32>(outCoord) + 0.5) * invOutSize;');
      const invExpIdx = csBody.indexOf('let invExp = 1.0 / expNow;');
      expect(uvIdx).toBeGreaterThan(reprojectIdx);
      expect(invExpIdx).toBeGreaterThan(reprojectIdx);
    }
    for (const seed of [RESOLVE_SEED_WGSL, RESOLVE_SEED_F16_WGSL]) {
      expect(seed).toContain('q = (q + subgroupShuffleXor(q, 8u)) * 0.25;');
    }
  });
});
