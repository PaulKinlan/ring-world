import { describe, expect, it } from 'vitest';
import {
  RESOLVE_COMPUTE_F16_WGSL,
  RESOLVE_COMPUTE_WGSL,
  RESOLVE_F16_WGSL,
  RESOLVE_WGSL,
} from './pass.ts';
import { cubicWeights } from './reproject.ts';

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

  it('issues raw sceneColor, 1x depth textureGather, and sky-gated motionTex before toWorkFast ALU in csResolve', () => {
    for (const src of [RESOLVE_COMPUTE_WGSL, RESOLVE_COMPUTE_F16_WGSL]) {
      const csStart = src.indexOf('fn csResolve(');
      const upscaleStart = src.indexOf('fn csUpscale(');
      expect(csStart).toBeGreaterThan(-1);
      expect(upscaleStart).toBeGreaterThan(csStart);
      const csBody = src.slice(csStart, upscaleStart);

      const colorIdx = csBody.indexOf('let rawC = textureLoad(sceneColor');
      const depthIdx = csBody.indexOf('let dQuad = textureGather(sceneDepth');
      const motionIdx = csBody.indexOf('textureLoad(motionTex');
      const workIdx = csBody.indexOf('let centre = toWorkFast(');
      const reprojectIdx = csBody.indexOf('reprojectFromMatrices(nearUv, nearDepth)');
      expect(colorIdx).toBeGreaterThan(-1);
      expect(depthIdx).toBeGreaterThan(colorIdx);
      expect(motionIdx).toBeGreaterThan(depthIdx);
      expect(workIdx).toBeGreaterThan(motionIdx);
      expect(reprojectIdx).toBeGreaterThan(workIdx);

      // (1a) 5-tap '+' cross: no checkerboard diagonal taps, 9/5 moment scaling.
      expect(csBody).not.toContain('rawD0');
      expect(csBody).not.toContain('rawD1');
      expect(csBody).toContain('let m1 = sum1 * hf(9.0 / 5.0);');
      expect(csBody).toContain('let m2 = sum2 * hf(9.0 / 5.0);');

      // (1b) 1x textureGather 2x2 depth dilation replaces 5x textureLoad(sceneDepth).
      expect(csBody).not.toContain('textureLoad(sceneDepth');
      expect(csBody.match(/textureGather\(sceneDepth/g)?.length).toBe(1);

      // (1c) Zero-fetch YCoCg soft-blend synthesis skips resolveFinish's tail sceneColor sample.
      expect(csBody).toContain('let step = resolvePrepare(');
      expect(csBody).toContain('let resolved = resolveFinalize(step, centre, soft, invExp);');
      expect(csBody).not.toContain('resolveFinish(');
      expect(csBody).not.toContain('textureSampleLevel(sceneColor');

      // (1d) Sky motion skip nested inside the specialization-matched motion guard.
      expect(csBody).toContain('if (params.mode.y <= 0.5)');
      expect(csBody).toContain('if (nearDepth > 0.0)');
      expect(src).toContain('min(histFrac.x, histFrac.y) > 0.36');
    }
  });
});

describe('resolve fetch-diet mathematical invariants (#4722)', () => {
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

  it('zero-fetch YCoCg soft-blend synthesis is strictly convex inside [lo, hi] and matches bilinear on both axes', () => {
    type Vec3 = readonly [number, number, number];
    const axes = [0, 1, 2] as const;
    const centre: Vec3 = [0.6, 0.1, -0.05];
    const cL: Vec3 = [0.2, -0.2, 0.15];
    const cR: Vec3 = [1.4, 0.3, -0.25];
    const cU: Vec3 = [0.9, 0.0, 0.2];
    const cD: Vec3 = [0.4, -0.1, -0.15];
    const lo: Vec3 = [
      Math.min(centre[0], cL[0], cR[0], cU[0], cD[0]),
      Math.min(centre[1], cL[1], cR[1], cU[1], cD[1]),
      Math.min(centre[2], cL[2], cR[2], cU[2], cD[2]),
    ];
    const hi: Vec3 = [
      Math.max(centre[0], cL[0], cR[0], cU[0], cD[0]),
      Math.max(centre[1], cL[1], cR[1], cU[1], cD[1]),
      Math.max(centre[2], cL[2], cR[2], cU[2], cD[2]),
    ];

    const synth = (dx: number, dy: number): Vec3 => {
      const wx = Math.min(Math.max(Math.abs(dx), 0), 0.5);
      const wy = Math.min(Math.max(Math.abs(dy), 0), 0.5);
      const h = dx >= 0 ? cR : cL;
      const v = dy >= 0 ? cD : cU;
      return [
        centre[0] + (h[0] - centre[0]) * wx + (v[0] - centre[0]) * wy,
        centre[1] + (h[1] - centre[1]) * wx + (v[1] - centre[1]) * wy,
        centre[2] + (h[2] - centre[2]) * wx + (v[2] - centre[2]) * wy,
      ];
    };

    for (let dx = -0.8; dx <= 0.8; dx += 0.1) {
      for (let dy = -0.8; dy <= 0.8; dy += 0.1) {
        const s = synth(dx, dy);
        for (const k of axes) {
          expect(s[k]).toBeGreaterThanOrEqual(lo[k] - 1e-6);
          expect(s[k]).toBeLessThanOrEqual(hi[k] + 1e-6);
        }
      }
    }
    // Exact linear interpolation along the X and Y axes.
    expect(synth(0.35, 0)).toEqual(axes.map((k) => centre[k] + (cR[k] - centre[k]) * 0.35));
    expect(synth(0, -0.4)).toEqual(axes.map((k) => centre[k] + (cU[k] - centre[k]) * 0.4));
  });

  it('texel-center Catmull-Rom bypass only triggers when both axes are within 0.14 px of a texel centre', () => {
    const out: [number, number, number, number] = [0, 0, 0, 0];
    const bypass = (fx: number, fy: number) =>
      Math.min(Math.abs(fx - 0.5), Math.abs(fy - 0.5)) > 0.36;

    // Never bypass when either axis sits at the midpoint (maximum bilinear blur).
    expect(bypass(0.02, 0.5)).toBe(false);
    expect(bypass(0.5, 0.98)).toBe(false);
    expect(bypass(0.15, 0.15)).toBe(false);
    // Bypass near a texel corner on both axes, where Catmull-Rom negative lobes stay small.
    expect(bypass(0.05, 0.95)).toBe(true);
    expect(bypass(0.13, 0.87)).toBe(true);

    for (const f of [0.0, 0.05, 0.1, 0.139, 0.861, 0.95, 1.0]) {
      cubicWeights(f, 0.6, out);
      expect(Math.abs(out[0]) + Math.abs(out[3])).toBeLessThan(0.075);
    }
  });
});
