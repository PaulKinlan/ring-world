import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Rgb } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { luminanceRec709 } from './exposure.ts';
import {
  acesFitted,
  applyGradePreset,
  buildTonemapWgsl,
  computeStarWhiteBalance,
  DEFAULT_POST_DIALS,
  DEMO_BLOOM_MIX,
  demoPostReference,
  evaluateTonemapCpu,
  GRADE_PRESETS,
  POST_TONEMAP_WGSL,
  PostToneMapStage,
  packTonemapParams,
  REFERENCE_STAR_RGB,
  TONEMAP_PARAMS_FLOATS,
} from './tonemap.ts';

describe('ACES-fitted filmic tone map', () => {
  it('is monotonically non-decreasing across the full HDR luminance range for greyscale and colour ramps', () => {
    const hues: readonly Rgb[] = [
      [1, 1, 1],
      [1.0, 0.65, 0.3], // golden sunlight
      [0.25, 0.55, 1.0], // sky scatter
      [0.62, 0.11, 0.05], // crimson foliage
      [0.25, 0.45, 0.12], // grass downs
    ];
    for (const hue of hues) {
      let prevL = -1;
      for (let i = 0; i <= 160; i++) {
        const scale = i === 0 ? 0 : 0.001 * 1.1 ** i;
        const mapped = acesFitted([hue[0] * scale, hue[1] * scale, hue[2] * scale]);
        for (const ch of mapped) {
          expect(Number.isFinite(ch)).toBe(true);
          expect(ch).toBeGreaterThanOrEqual(0);
          expect(ch).toBeLessThanOrEqual(1);
        }
        const lum = luminanceRec709(mapped[0], mapped[1], mapped[2]);
        expect(lum).toBeGreaterThanOrEqual(prevL - 1e-6);
        prevL = lum;
      }
    }

    // Strict increase for midtone neutrals.
    const lo = acesFitted([0.05, 0.05, 0.05])[0];
    const mid = acesFitted([0.5, 0.5, 0.5])[0];
    const hi = acesFitted([5.0, 5.0, 5.0])[0];
    expect(lo).toBeGreaterThan(0);
    expect(mid).toBeGreaterThan(lo);
    expect(hi).toBeGreaterThan(mid);
    expect(hi).toBeLessThanOrEqual(1);
  });

  it('matches demos/proof-of-look POST defaults within 2% across radiance, bloom and UV positions', () => {
    const hdrSamples: readonly Rgb[] = [
      [0, 0, 0],
      [0.01, 0.012, 0.018],
      [0.08, 0.06, 0.04],
      [0.22, 0.25, 0.14],
      [0.5, 0.5, 0.5],
      [1.2, 0.78, 0.42],
      [2.8, 2.2, 1.6],
      [8.0, 5.5, 3.0],
      [40.0, 36.0, 28.0],
    ];
    const bloom: Rgb = [0.6, 0.45, 0.3];
    const uvs: readonly (readonly [number, number])[] = [
      [0.5, 0.5],
      [0.2, 0.35],
      [0.05, 0.95],
    ];
    let maxDiff = 0;
    let maxMidtoneDiff = 0;
    for (const hdr of hdrSamples) {
      const isMidOrBright = hdr[0] >= 0.08;
      for (const uv of uvs) {
        const fragPos: readonly [number, number] = [uv[0] * 1280, uv[1] * 720];
        const expected = demoPostReference({
          hdr,
          bloom,
          exposure: 1.0,
          bloomMix: DEMO_BLOOM_MIX,
          uv,
          fragPos,
          grainSeed: 17,
          includeGrain: true,
        });
        const actual = evaluateTonemapCpu({
          hdr,
          bloom,
          exposure: 1.0,
          dials: DEFAULT_POST_DIALS,
          uv,
          fragPos,
          grainSeed: 17,
          gammaEncode: true,
        });
        for (let c = 0; c < 3; c++) {
          const diff = Math.abs((actual[c] ?? 0) - (expected[c] ?? 0));
          maxDiff = Math.max(maxDiff, diff);
          if (isMidOrBright) maxMidtoneDiff = Math.max(maxMidtoneDiff, diff);
        }
      }
    }
    // Midtones & highlights stay within 2% of proof-of-look; deep shadows sit ~0.02–0.034 deeper
    // under exact IEC 61966-2-1 sRGB EOTF instead of lifted pow(1/2.2) (#1073).
    expect(maxMidtoneDiff).toBeLessThan(0.02);
    expect(maxDiff).toBeLessThan(0.036);
  });

  it('keeps GAMMA_ENCODE=true exact IEC 61966-2-1 sRGB parity with -srgb linear output (#1073)', () => {
    const noGrain = { ...DEFAULT_POST_DIALS, grain: 0 };
    const samples: readonly Rgb[] = [
      [0.0, 0.0, 0.0],
      [0.004, 0.006, 0.009],
      [0.02, 0.03, 0.015],
      [0.18, 0.24, 0.12],
      [1.2, 0.85, 0.5],
      [8.0, 6.0, 4.0],
    ];
    for (const hdr of samples) {
      const encoded = evaluateTonemapCpu({
        hdr,
        bloom: hdr,
        exposure: 1.0,
        dials: noGrain,
        uv: [0.5, 0.5],
        gammaEncode: true,
      });
      const linear = evaluateTonemapCpu({
        hdr,
        bloom: hdr,
        exposure: 1.0,
        dials: noGrain,
        uv: [0.5, 0.5],
        gammaEncode: false,
      });
      for (let c = 0; c < 3; c++) {
        const x = linear[c] ?? 0;
        const expectedSrgb = x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
        expect(encoded[c]).toBeCloseTo(expectedSrgb, 6);
      }
    }
  });

  it('keeps the full default tonemap curve monotonic in exposure-scaled luminance', () => {
    let prevL = -1;
    const noGrain = { ...DEFAULT_POST_DIALS, grain: 0 };
    for (let i = 0; i <= 120; i++) {
      const v = i === 0 ? 0 : 0.002 * 1.1 ** i;
      const out = evaluateTonemapCpu({
        hdr: [v, v, v],
        bloom: [v, v, v],
        exposure: 1.0,
        dials: noGrain,
        uv: [0.5, 0.5],
        gammaEncode: true,
      });
      const lum = luminanceRec709(out[0], out[1], out[2]);
      expect(lum).toBeGreaterThanOrEqual(prevL - 1e-6);
      prevL = lum;
    }
  });
});

describe('star-class white balance and art dials', () => {
  it('returns neutral [1, 1, 1] for the solar yellow reference star and luminance-normalizes shifts', () => {
    const yellow = computeStarWhiteBalance(REFERENCE_STAR_RGB, 0.25);
    expect(yellow[0]).toBeCloseTo(1, 5);
    expect(yellow[1]).toBeCloseTo(1, 5);
    expect(yellow[2]).toBeCloseTo(1, 5);

    // Zero strength always disables white-balance correction.
    expect(computeStarWhiteBalance([1.0, 0.522, 0.195], 0)).toEqual([1, 1, 1]);

    // Red dwarf boosts cool blue relative to red while keeping luminance gain = 1.
    const red = computeStarWhiteBalance([1.0, 0.522, 0.195], 0.25);
    expect(red[2]).toBeGreaterThan(red[0]);
    expect(luminanceRec709(red[0], red[1], red[2])).toBeCloseTo(1, 5);

    // White F/A star shifts warmer (more red relative to blue) while keeping luminance gain = 1.
    const white = computeStarWhiteBalance([0.829, 0.842, 1.0], 0.25);
    expect(white[0]).toBeGreaterThan(white[2]);
    expect(luminanceRec709(white[0], white[1], white[2])).toBeCloseTo(1, 5);
  });

  it('responds cleanly to lift, gamma, gain, vignette, bloom and grain dials', () => {
    const base = evaluateTonemapCpu({
      hdr: [0.3, 0.3, 0.3],
      bloom: [2.0, 2.0, 2.0],
      exposure: 1.0,
      dials: { ...DEFAULT_POST_DIALS, grain: 0 },
      uv: [0.1, 0.1],
    });
    const noBloom = evaluateTonemapCpu({
      hdr: [0.3, 0.3, 0.3],
      bloom: [2.0, 2.0, 2.0],
      exposure: 1.0,
      dials: { ...DEFAULT_POST_DIALS, grain: 0 },
      artDialBloom: 0,
      uv: [0.1, 0.1],
    });
    const lifted = evaluateTonemapCpu({
      hdr: [0.0, 0.0, 0.0],
      bloom: [0.0, 0.0, 0.0],
      exposure: 1.0,
      dials: { ...DEFAULT_POST_DIALS, grain: 0, lift: [0.1, 0.05, 0.0] },
      uv: [0.5, 0.5],
    });
    const brighterGamma = evaluateTonemapCpu({
      hdr: [0.3, 0.3, 0.3],
      bloom: [2.0, 2.0, 2.0],
      exposure: 1.0,
      dials: { ...DEFAULT_POST_DIALS, grain: 0, gamma: [1.3, 1.3, 1.3] },
      uv: [0.1, 0.1],
    });
    const higherGain = evaluateTonemapCpu({
      hdr: [0.3, 0.3, 0.3],
      bloom: [2.0, 2.0, 2.0],
      exposure: 1.0,
      dials: { ...DEFAULT_POST_DIALS, grain: 0, gain: [1.25, 1.25, 1.25] },
      uv: [0.1, 0.1],
    });
    const noVignette = evaluateTonemapCpu({
      hdr: [0.3, 0.3, 0.3],
      bloom: [2.0, 2.0, 2.0],
      exposure: 1.0,
      dials: { ...DEFAULT_POST_DIALS, grain: 0, vignette: 0 },
      uv: [0.1, 0.1],
    });

    expect(noBloom[0]).toBeLessThan(base[0]);
    expect(lifted[0]).toBeGreaterThan(lifted[1]);
    expect(lifted[1]).toBeGreaterThan(lifted[2]);
    expect(brighterGamma[0]).toBeGreaterThan(base[0]);
    expect(higherGain[0]).toBeGreaterThan(base[0]);
    expect(noVignette[0]).toBeGreaterThan(base[0]);
  });

  it('applies dithering grain in sRGB display space on -srgb targets (gammaEncode=false)', () => {
    let maxSrgbCode = 0;
    for (let x = 0; x < 64; x++) {
      const lin = evaluateTonemapCpu({
        hdr: [0, 0, 0],
        bloom: [0, 0, 0],
        exposure: 1,
        dials: DEFAULT_POST_DIALS,
        uv: [0.5, 0.5],
        fragPos: [x + 0.5, x * 3 + 0.5],
        gammaEncode: false,
      })[0];
      const enc = lin <= 0.0031308 ? lin * 12.92 : 1.055 * lin ** (1 / 2.4) - 0.055;
      if (enc * 255 > maxSrgbCode) maxSrgbCode = enc * 255;
    }
    // Default grain is 1.5 / 255 centered around 0 -> peak +0.75 code values even at black.
    expect(maxSrgbCode).toBeGreaterThan(0.5);
    expect(maxSrgbCode).toBeLessThanOrEqual(0.7501);
  });

  it('packs TonemapParams into 32 aligned floats and provides named grade presets', () => {
    expect(Object.keys(GRADE_PRESETS)).toEqual(
      expect.arrayContaining([
        'arcward-default',
        'golden-hour',
        'high-day',
        'long-dusk',
        'neutral',
      ]),
    );
    const dusk = applyGradePreset(DEFAULT_POST_DIALS, 'long-dusk');
    expect(dusk.shadowTint[2]).toBeGreaterThan(dusk.shadowTint[0]);

    const buf = new Float32Array(TONEMAP_PARAMS_FLOATS);
    packTonemapParams(buf, {
      dials: DEFAULT_POST_DIALS,
      whiteBalance: [1.02, 1.0, 0.96],
      grainSeed: 42,
      artDialBloom: 0.5,
      artDialGrain: 0,
      exposureCompensationStops: 1.5,
    });
    expect(buf[0]).toBeCloseTo(DEMO_BLOOM_MIX * 0.5, 6);
    expect(buf[2]).toBeCloseTo(1.5, 6);
    expect(buf[4]).toBeCloseTo(1.02, 6);
    expect(buf[19]).toBe(0); // grain disabled when artDialGrain = 0
    expect(buf[23]).toBe(42);
    expect(buf[29]).toBeCloseTo(1, 6);
  });

  it('applies cool-indigo shadow / warm-amber highlight grading strictly across eclipse penumbra (0 < sunVis < 1)', () => {
    const noGrain = { ...DEFAULT_POST_DIALS, grain: 0 };
    // Full day (sunVisible=1) and full eclipse/night (sunVisible=0) remain identical to ungraded baseline.
    const dayShadow = evaluateTonemapCpu({
      hdr: [0.02, 0.02, 0.02],
      bloom: [0.02, 0.02, 0.02],
      exposure: 1,
      dials: noGrain,
      uv: [0.5, 0.5],
      sunVisible: 1,
    });
    const zeroOff = evaluateTonemapCpu({
      hdr: [0.02, 0.02, 0.02],
      bloom: [0.02, 0.02, 0.02],
      exposure: 1,
      dials: { ...noGrain, eclipsePenumbraTint: 0 },
      uv: [0.5, 0.5],
      sunVisible: 0.5,
    });
    expect(zeroOff).toEqual(dayShadow);

    const nightShadow = evaluateTonemapCpu({
      hdr: [0.02, 0.02, 0.02],
      bloom: [0.02, 0.02, 0.02],
      exposure: 1,
      dials: noGrain,
      uv: [0.5, 0.5],
      sunVisible: 0,
    });
    expect(nightShadow).toEqual(dayShadow);

    // Mid-penumbra (sunVisible = 0.5): low-luma shadows shift cooler (higher B/R ratio),
    // high-luma highlights shift warmer amber (higher R/B ratio).
    const penShadow = evaluateTonemapCpu({
      hdr: [0.02, 0.02, 0.02],
      bloom: [0.02, 0.02, 0.02],
      exposure: 1,
      dials: noGrain,
      uv: [0.5, 0.5],
      sunVisible: 0.5,
    });
    expect(penShadow[2] / penShadow[0]).toBeGreaterThan((dayShadow[2] / dayShadow[0]) * 1.12);

    const dayHi = evaluateTonemapCpu({
      hdr: [0.65, 0.65, 0.65],
      bloom: [0.65, 0.65, 0.65],
      exposure: 1,
      dials: noGrain,
      uv: [0.5, 0.5],
      sunVisible: 1,
    });
    const penHi = evaluateTonemapCpu({
      hdr: [0.65, 0.65, 0.65],
      bloom: [0.65, 0.65, 0.65],
      exposure: 1,
      dials: noGrain,
      uv: [0.5, 0.5],
      sunVisible: 0.5,
    });
    expect(penHi[0] / penHi[2]).toBeGreaterThan((dayHi[0] / dayHi[2]) * 1.06);
  });

  it('sanitizes non-finite dials and inputs in computeStarWhiteBalance, packTonemapParams, and evaluateTonemapCpu', () => {
    const wb = computeStarWhiteBalance([Number.NaN, 0.9, Number.POSITIVE_INFINITY], Number.NaN);
    for (const ch of wb) {
      expect(Number.isFinite(ch)).toBe(true);
      expect(ch).toBeGreaterThan(0);
    }

    const badDials = {
      ...DEFAULT_POST_DIALS,
      bloom: Number.NaN,
      grain: Number.POSITIVE_INFINITY,
      exposureCompensation: Number.NaN,
      manualExposure: Number.NaN,
      vignette: Number.NaN,
      saturation: Number.NaN,
      preExposureScale: Number.NaN,
      shadowTint: [Number.NaN, 1, 1] as const,
      highlightTint: [1, Number.NaN, 1] as const,
      lift: [Number.NaN, 0, 0] as const,
      gamma: [Number.NaN, 1, 1] as const,
      gain: [1, Number.NaN, 1] as const,
      eclipsePenumbraTint: Number.NaN,
    };
    const buf = new Float32Array(TONEMAP_PARAMS_FLOATS);
    packTonemapParams(buf, {
      dials: badDials,
      whiteBalance: [Number.NaN, 1, 1],
      grainSeed: Number.NaN,
      artDialBloom: Number.NaN,
      artDialGrain: Number.NaN,
      exposureCompensationStops: Number.NaN,
    });
    for (let i = 0; i < buf.length; i++) {
      expect(Number.isFinite(buf[i])).toBe(true);
    }

    const rgb = evaluateTonemapCpu({
      hdr: [Number.NaN, 0.5, Number.POSITIVE_INFINITY],
      bloom: [Number.NaN, 0.2, 0.2],
      exposure: Number.NaN,
      dials: badDials,
      uv: [Number.NaN, 0.5],
      sunVisible: Number.NaN,
      grainSeed: Number.NaN,
    });
    for (const ch of rgb) {
      expect(Number.isFinite(ch)).toBe(true);
      expect(ch).toBeGreaterThanOrEqual(0);
      expect(ch).toBeLessThanOrEqual(1);
    }
  });

  it('guards WGSL log2(0) UB, stays power-free, guards empty sceneTex dims, and clears #attachment.view when beginRenderPass throws (#1531)', () => {
    expect(POST_TONEMAP_WGSL).toContain('sqrt(max(x, tvec3(tf16(0.0031308))))');
    expect(POST_TONEMAP_WGSL).toContain('exp2(log2(max(c, vec3<f32>(1e-7))) * invGamma)');
    expect(POST_TONEMAP_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(POST_TONEMAP_WGSL).toContain('textureDimensions(sceneTex, 0)');

    const hadBuf = 'GPUBufferUsage' in globalThis;
    const hadStage = 'GPUShaderStage' in globalThis;
    if (!hadBuf) vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    if (!hadStage) vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    try {
      const device = {
        createSampler: () => ({}),
        createBuffer: () => ({ destroy() {} }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;
      const stage = new PostToneMapStage(device);
      let capturedDesc: GPURenderPassDescriptor | null = null;
      const encoder = {
        beginRenderPass(desc: GPURenderPassDescriptor) {
          capturedDesc = desc;
          throw new Error('simulated beginRenderPass failure');
        },
      } as unknown as GPUCommandEncoder;

      expect(() =>
        stage.encode(encoder, {
          frameUniforms: {} as GPUBuffer,
          sceneView: {} as GPUTextureView,
          bloomView: {} as GPUTextureView,
          exposureStateBuffer: {} as GPUBuffer,
          outputView: { id: 'swapchain' } as unknown as GPUTextureView,
          outputFormat: 'bgra8unorm',
          params: new Float32Array(TONEMAP_PARAMS_FLOATS),
        }),
      ).toThrow('simulated beginRenderPass failure');
      expect(capturedDesc).not.toBeNull();
      const att = Array.from(
        (capturedDesc as unknown as GPURenderPassDescriptor).colorAttachments,
      )[0] as GPURenderPassColorAttachment;
      expect(att.view).toBeUndefined();
      stage.destroy();
    } finally {
      if (!hadBuf || !hadStage) vi.unstubAllGlobals();
    }
  });

  it('guards WGSL exp2 overflow & empty sceneTex, prototype preset IDs, nullish tuples, and pass.end()/destroy() throws', () => {
    expect(POST_TONEMAP_WGSL).toContain(
      'let expComp = clamp(params.exposureBloom.z + frameComp, -20.0, 20.0);',
    );
    expect(POST_TONEMAP_WGSL).toContain('if (sceneDims.x > 0 && sceneDims.y > 0)');

    // Unknown or prototype preset IDs must fall back cleanly instead of throwing.
    const protoPreset = applyGradePreset(null as never, 'constructor' as never);
    expect(protoPreset.shadowTint).toEqual(GRADE_PRESETS['arcward-default'].shadowTint);
    expect(computeStarWhiteBalance(null as never, 0.25).every(Number.isFinite)).toBe(true);
    expect(acesFitted(null as never)).toEqual([0, 0, 0]);

    const buf = new Float32Array(TONEMAP_PARAMS_FLOATS);
    packTonemapParams(buf, {
      dials: {
        ...DEFAULT_POST_DIALS,
        shadowTint: null as never,
        highlightTint: null as never,
        lift: null as never,
        gamma: null as never,
        gain: null as never,
      },
      whiteBalance: null as never,
      grainSeed: 0,
    });
    expect(buf.every(Number.isFinite)).toBe(true);
    const out = evaluateTonemapCpu({
      hdr: null as never,
      bloom: null as never,
      exposure: 1,
      dials: null as never,
      uv: null as never,
    });
    expect(out.every(Number.isFinite)).toBe(true);

    const hadBuf = 'GPUBufferUsage' in globalThis;
    const hadStage = 'GPUShaderStage' in globalThis;
    if (!hadBuf) vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    if (!hadStage) vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    try {
      const device = {
        createSampler: () => ({}),
        createBuffer: () => ({
          destroy() {
            throw new Error('lost device params destroy');
          },
        }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;
      const stage = new PostToneMapStage(device);
      let capturedDesc: GPURenderPassDescriptor | null = null;
      const encoder = {
        beginRenderPass(desc: GPURenderPassDescriptor) {
          capturedDesc = desc;
          return {
            setPipeline() {},
            setBindGroup() {},
            draw() {},
            end() {
              throw new Error('pass.end boom');
            },
          };
        },
      } as unknown as GPUCommandEncoder;

      expect(() =>
        stage.encode(encoder, {
          frameUniforms: {} as GPUBuffer,
          sceneView: {} as GPUTextureView,
          bloomView: {} as GPUTextureView,
          exposureStateBuffer: {} as GPUBuffer,
          outputView: { id: 'swapchain' } as unknown as GPUTextureView,
          outputFormat: 'bgra8unorm',
          params: new Float32Array(TONEMAP_PARAMS_FLOATS),
        }),
      ).toThrow('pass.end boom');
      const att = Array.from(
        (capturedDesc as unknown as GPURenderPassDescriptor).colorAttachments,
      )[0] as GPURenderPassColorAttachment;
      expect(att.view).toBeUndefined();
      expect(() => stage.destroy()).not.toThrow();
    } finally {
      if (!hadBuf || !hadStage) vi.unstubAllGlobals();
    }
  });

  it('pins tonemap.wgsl specialization overrides, conditional shader-f16, zero flat varyings, and lazy caching', async () => {
    expect(POST_TONEMAP_WGSL).not.toContain('enable f16;');
    expect(POST_TONEMAP_WGSL).not.toContain('@interpolate(flat)');
    expect(buildTonemapWgsl(false)).toBe(POST_TONEMAP_WGSL);
    const f16Wgsl = buildTonemapWgsl(true);
    expect(f16Wgsl.startsWith('enable f16;\n')).toBe(true);
    expect(f16Wgsl).toContain('alias tf16 = f16;');
    expect(f16Wgsl).toContain('alias tvec3 = vec3<f16>;');
    expect(POST_TONEMAP_WGSL).toContain('override TM_USE_SPEC: bool = false;');
    expect(POST_TONEMAP_WGSL).toContain('override TM_HAS_BLOOM: bool = true;');
    expect(POST_TONEMAP_WGSL).toContain('override TM_HAS_GRAIN: bool = true;');
    expect(POST_TONEMAP_WGSL).toContain('override TM_HAS_GAMMA: bool = false;');
    expect(POST_TONEMAP_WGSL).toContain('override TM_HAS_LIFT_GAIN: bool = false;');
    expect(POST_TONEMAP_WGSL).toContain('override TM_HAS_VIGNETTE: bool = true;');
    expect(POST_TONEMAP_WGSL).toContain('override TM_CHECK_ART_DIAL: bool = false;');

    const hadBuf = 'GPUBufferUsage' in globalThis;
    const hadStage = 'GPUShaderStage' in globalThis;
    if (!hadBuf) vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    if (!hadStage) vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    try {
      const basePipe = { id: 'base-pipe' } as unknown as GPURenderPipeline;
      const usedPipes: GPURenderPipeline[] = [];
      const shaderCodes: string[] = [];
      const pending: Array<{
        desc: GPURenderPipelineDescriptor;
        resolve: (p: GPURenderPipeline) => void;
      }> = [];
      const makeDevice = (hasF16: boolean) =>
        ({
          features: new Set(hasF16 ? ['shader-f16'] : []),
          createSampler: () => ({}),
          createBuffer: () => ({ destroy() {} }),
          createBindGroupLayout: () => ({}),
          createPipelineLayout: () => ({}),
          createShaderModule: (desc: { code: string }) => {
            shaderCodes.push(desc.code);
            return {};
          },
          createRenderPipeline: () => basePipe,
          createRenderPipelineAsync: vi.fn((desc: GPURenderPipelineDescriptor) => {
            return new Promise<GPURenderPipeline>((resolve) => {
              pending.push({ desc, resolve });
            });
          }),
          createBindGroup: () => ({}),
          queue: { writeBuffer() {} },
        }) as unknown as GPUDevice;
      const encoder = {
        beginRenderPass: () => ({
          setPipeline: (p: GPURenderPipeline) => usedPipes.push(p),
          setBindGroup() {},
          draw() {},
          end() {},
        }),
      } as unknown as GPUCommandEncoder;

      // Pure-f32 fallback when shader-f16 is absent.
      const f32Stage = new PostToneMapStage(makeDevice(false));
      expect(shaderCodes[0]?.startsWith('enable f16;\n')).toBe(false);
      f32Stage.destroy();

      const stage = new PostToneMapStage(makeDevice(true));
      expect(shaderCodes[1]?.startsWith('enable f16;\n')).toBe(true);
      const params = new Float32Array(TONEMAP_PARAMS_FLOATS);
      packTonemapParams(params, {
        dials: DEFAULT_POST_DIALS,
        whiteBalance: [1, 1, 1],
        grainSeed: 3,
      });

      const baseOpts = {
        frameUniforms: {} as GPUBuffer,
        sceneView: {} as GPUTextureView,
        bloomView: {} as GPUTextureView,
        exposureStateBuffer: {} as GPUBuffer,
        outputView: {} as GPUTextureView,
        outputFormat: 'bgra8unorm' as GPUTextureFormat,
        params,
      };

      // Frame 1 uses baseline while queuing 1 async specialized compile.
      stage.encode(encoder, baseOpts);
      expect(usedPipes[0]).toBe(basePipe);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.desc.fragment?.constants).toEqual({
        GAMMA_ENCODE: 1,
        TM_USE_SPEC: 1,
        TM_HAS_BLOOM: 1,
        TM_HAS_GRAIN: 1,
        TM_HAS_GAMMA: 0,
        TM_HAS_LIFT_GAIN: 0,
        TM_HAS_VIGNETTE: 1,
        TM_CHECK_ART_DIAL: 0,
        TM_HAS_RCAS: 0,
        TM_HDR: 0,
        TM_EXTENDED: 0,
      });

      // Deduplicates while pending.
      stage.encode(encoder, baseOpts);
      expect(pending).toHaveLength(1);

      const specDefaultPipe = { id: 'spec-default' } as unknown as GPURenderPipeline;
      pending[0]?.resolve(specDefaultPipe);
      await Promise.resolve();

      stage.encode(encoder, baseOpts);
      expect(usedPipes[2]).toBe(specDefaultPipe);
      expect(pending).toHaveLength(1);

      // Distinct variant (-srgb, no bloom, neutral lift/gamma, no vignette, frame art dials enabled).
      packTonemapParams(params, {
        dials: { ...DEFAULT_POST_DIALS, ...GRADE_PRESETS.neutral, bloom: 0, grain: 0 },
        whiteBalance: [1, 1, 1],
        grainSeed: 0,
        useFrameArtDials: true,
      });
      stage.encode(encoder, { ...baseOpts, outputFormat: 'rgba8unorm-srgb' });
      expect(pending).toHaveLength(2);
      expect(pending[1]?.desc.fragment?.constants).toEqual({
        GAMMA_ENCODE: 0,
        TM_USE_SPEC: 1,
        TM_HAS_BLOOM: 0,
        TM_HAS_GRAIN: 0,
        TM_HAS_GAMMA: 0,
        TM_HAS_LIFT_GAIN: 0,
        TM_HAS_VIGNETTE: 0,
        TM_CHECK_ART_DIAL: 1,
        TM_HAS_RCAS: 0,
        TM_HDR: 0,
        TM_EXTENDED: 0,
      });

      // Toggle sharpening in the same format without reusing the no-RCAS pipeline.
      params[30] = 0.55;
      stage.encode(encoder, { ...baseOpts, outputFormat: 'rgba8unorm-srgb' });
      expect(pending[2]?.desc.fragment?.constants?.TM_HAS_RCAS).toBe(1);
      params[30] = 0.25;
      stage.encode(encoder, { ...baseOpts, outputFormat: 'rgba8unorm-srgb' });
      expect(pending).toHaveLength(3);
      pending[2]?.resolve(specDefaultPipe);
      await Promise.resolve();

      // Resolving after destroy() must not commit or throw.
      stage.destroy();
      pending[1]?.resolve({ id: 'stale' } as unknown as GPURenderPipeline);
      await Promise.resolve();
      expect(pending).toHaveLength(3);
    } finally {
      if (!hadBuf || !hadStage) vi.unstubAllGlobals();
    }
  });

  // Pure IEEE-754 binary16 round-to-nearest-even helper (matches GPU f16 arithmetic without ES2025 lib).
  const roundF16 = (x: number): number => {
    if (!Number.isFinite(x) || x === 0) return x;
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x);
    if (ax > 65504) return sign * Number.POSITIVE_INFINITY;
    if (ax < 2 ** -24) return sign * 0;
    const exp = Math.max(-14, Math.floor(Math.log2(ax)));
    const scale = 2 ** (10 - exp);
    const scaled = ax * scale;
    const fl = Math.floor(scaled);
    const frac = scaled - fl;
    const rounded = frac > 0.5 || (frac === 0.5 && fl % 2 === 1) ? fl + 1 : fl;
    const out = rounded / scale;
    return out > 65504 ? sign * Number.POSITIVE_INFINITY : sign * out;
  };

  it('runs ACES + exposure + split-tone in FTZ-safe tf16/tvec3 with <= 1/255 sRGB parity across [0, 65504] (#736)', () => {
    for (const wgsl of [POST_TONEMAP_WGSL, buildTonemapWgsl(true)]) {
      expect(wgsl).toContain('fn acesFitted(x: tvec3) -> tvec3 {');
      expect(wgsl).toContain('let r = tvec3(tf16(1.0)) / max(v, tvec3(tf16(1.0)));');
      expect(wgsl).toContain('let u = min(v, tvec3(tf16(1.0)));');
      expect(wgsl).toContain('let maxPreScaleH = tvec3(');
      expect(wgsl).toContain('c = min(c, maxPreScaleH) * expWbH;');
      expect(wgsl).toContain('let lumaIn = dot(min(c, tvec3(tf16(16.0))), tvec3(LUMA_WEIGHTS));');
    }

    const m1 = [
      [0.59719, 0.35458, 0.04823],
      [0.076, 0.90834, 0.01566],
      [0.0284, 0.13383, 0.83777],
    ] as const;
    const m2 = [
      [1.60475, -0.53108, -0.07367],
      [-0.10208, 1.10813, -0.00605],
      [-0.00327, -0.07276, 1.07602],
    ] as const;
    const srgb = (u: number): number =>
      u <= 0.0031308 ? u * 12.92 : 1.055 * u ** (1 / 2.4) - 0.055;
    const hIeee = roundF16;
    const hFtz = (x: number): number => {
      const y = roundF16(x);
      return Math.abs(y) < 2 ** -14 ? 0 : y;
    };
    const evalAces16 = (
      rgb: readonly [number, number, number],
      h: (x: number) => number,
    ): [number, number, number] => {
      const c = rgb.map((x) => h(x >= 0 ? Math.min(x, 64000) : 0)) as [number, number, number];
      const v = m1.map((row) =>
        h(h(h(h(row[0]) * c[0]) + h(h(row[1]) * c[1])) + h(h(row[2]) * c[2])),
      ) as [number, number, number];
      const q = v.map((vi) => {
        const r = h(h(1) / h(Math.max(vi, h(1))));
        const u = h(Math.min(vi, h(1)));
        const r2 = h(r * r);
        const a = h(h(u * h(u + h(h(0.0245786) * r))) - h(h(0.000090537) * r2));
        const b = h(h(u * h(h(h(0.983729) * u) + h(h(0.432951) * r))) + h(h(0.238081) * r2));
        return h(a / b);
      }) as [number, number, number];
      return m2.map((row) =>
        Math.min(
          1,
          Math.max(0, h(h(h(h(row[0]) * q[0]) + h(h(row[1]) * q[1])) + h(h(row[2]) * q[2]))),
        ),
      ) as [number, number, number];
    };

    const samples = [0, 0.002, 0.05, 0.42, 1.2, 10, 500, 16000, 65504];
    for (const h of [hIeee, hFtz]) {
      let maxU8Diff = 0;
      for (const r of samples) {
        for (const g of samples) {
          for (const b of samples) {
            const ref = acesFitted([r, g, b]);
            const got = evalAces16([r, g, b], h);
            for (let i = 0; i < 3; i++) {
              expect(Number.isFinite(got[i])).toBe(true);
              const d = Math.abs(
                Math.round(srgb(ref[i] ?? 0) * 255) - Math.round(srgb(got[i] ?? 0) * 255),
              );
              if (d > maxU8Diff) maxU8Diff = d;
            }
          }
        }
      }
      expect(maxU8Diff).toBeLessThanOrEqual(1);
      // Poisoned NaN / +Inf / -Inf channels map to finite [0, 64000, 0] matching WGSL ordered >= 0 check.
      const poisoned = evalAces16(
        [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
        h,
      );
      const clampedRef = acesFitted([0, 64000, 0]);
      for (let i = 0; i < 3; i++) {
        expect(Number.isFinite(poisoned[i])).toBe(true);
        expect(Math.abs((poisoned[i] ?? 0) - (clampedRef[i] ?? 0))).toBeLessThan(0.01);
      }
    }
  });

  it('uses half-SFU sqrt minimax linearToSrgb, f32-radial vignette & vec4<f32> output with <= 1 LSB parity across all 15,361 f16 values (#5297, #6523)', () => {
    for (const wgsl of [POST_TONEMAP_WGSL, buildTonemapWgsl(true)]) {
      expect(wgsl).toContain('fn fsTonemap(in: VertexOut) -> @location(0) vec4<f32> {');
      expect(wgsl).not.toContain('-> @location(0) vec4<tf16>');
      expect(wgsl).toContain('let q = in.uv - vec2<f32>(0.5);');
      expect(wgsl).toContain('co *= tf16(clamp(1.0 - dot(q, q) * vigRaw, 0.0, 1.0));');
      const srgbBody = wgsl.slice(wgsl.indexOf('fn linearToSrgb('), wgsl.indexOf('fn fsTonemap('));
      expect(srgbBody).toContain('sqrt(max(x, tvec3(tf16(0.0031308))))');
      expect(srgbBody).not.toContain('exp2(');
      expect(srgbBody).not.toContain('log2(');
    }

    const exact = (x: number): number =>
      x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
    const c5 = [0.536862, 0.987228, -0.146707, 0.10491, -0.315585, 0.415639] as const;
    const roundF16Ftz = (x: number): number => {
      const y = roundF16(x);
      return Math.abs(y) < 2 ** -14 ? 0 : y;
    };
    const f16ToF32 = (bits: number): number => {
      const exp = (bits >>> 10) & 0x1f;
      const frac = bits & 0x3ff;
      if (exp === 0) return 2 ** -14 * (frac / 1024);
      return 2 ** (exp - 15) * (1 + frac / 1024);
    };
    const evalFit = (x: number, h: (v: number) => number): number => {
      const cx = h(Math.min(Math.max(x, 0), 1));
      const thr = h(0.0031308);
      const lo = h(cx * h(12.92));
      const s = h(Math.sqrt(Math.max(cx, thr)));
      const u = h(s - h(0.5));
      let hi = h(c5[5]);
      for (let j = 4; j >= 0; j--) {
        hi = h(h(hi * u) + h(c5[j] as number));
      }
      return cx <= thr ? lo : hi;
    };

    for (const [h, maxAbsBudget] of [
      [(v: number) => Math.fround(v), 0.0005],
      [roundF16, 0.0012],
      [roundF16Ftz, 0.0012],
    ] as const) {
      let prev = -1;
      let maxErr = 0;
      let max8 = 0;
      for (let bits = 0; bits <= 0x3c00; bits++) {
        const x = f16ToF32(bits);
        const y = evalFit(x, h);
        expect(Number.isFinite(y)).toBe(true);
        expect(y).toBeGreaterThanOrEqual(prev - 1e-6);
        prev = y;
        const ref = exact(x);
        const err = Math.abs(y - ref);
        if (err > maxErr) maxErr = err;
        const d8 = Math.abs(Math.round(Math.min(1, Math.max(0, y)) * 255) - Math.round(ref * 255));
        if (d8 > max8) max8 = d8;
      }
      expect(maxErr).toBeLessThan(maxAbsBudget);
      expect(max8).toBeLessThanOrEqual(1);
    }
  });

  it('keeps vignette radial math in f32 so Retina 2880x1800 edge pixels at vignette=16 preserve <= 1 LSB parity (#5297)', () => {
    const srgbRef = (x: number): number =>
      x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
    const f32 = Math.fround;
    const co = roundF16(0.8);
    const vig = 16;

    for (const [uv, expectCollapse] of [
      [[(2159 + 0.5) / 2880, (900 + 0.5) / 1800], true],
      [[2159 / 2880, 900 / 1800], false],
    ] as const) {
      const qx = f32(f32(uv[0]) - 0.5);
      const qy = f32(f32(uv[1]) - 0.5);
      const factorF32 = Math.min(1, Math.max(0, f32(1 - f32(f32(qx * qx + qy * qy) * vig))));
      const outF32Radial = roundF16(co * roundF16(factorF32));
      const outRef = co * factorF32;

      const u8F32Radial = Math.round(srgbRef(outF32Radial) * 255);
      const u8Ref = Math.round(srgbRef(outRef) * 255);
      expect(u8Ref).toBeGreaterThanOrEqual(3);
      expect(u8F32Radial).toBeGreaterThanOrEqual(3);
      expect(Math.abs(u8F32Radial - u8Ref)).toBeLessThanOrEqual(1);

      if (expectCollapse) {
        // Verify why f16 pre-rounding of in.uv was rejected: at Retina pixel center (2159, 900) it collapses to 0.
        const qx16 = roundF16(roundF16(uv[0]) - roundF16(0.5));
        const qy16 = roundF16(roundF16(uv[1]) - roundF16(0.5));
        const collapsed = Math.min(
          1,
          Math.max(0, roundF16(1 - roundF16(roundF16(qx16 * qx16 + qy16 * qy16) * vig))),
        );
        expect(collapsed).toBe(0);
      }
    }
  });

  it('falls back cleanly from POST_TONEMAP_F16_WGSL to f32 POST_TONEMAP_WGSL on shader/pipeline failure (#6523)', async () => {
    const hadBuf = 'GPUBufferUsage' in globalThis;
    const hadStage = 'GPUShaderStage' in globalThis;
    if (!hadBuf) vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    if (!hadStage) vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    try {
      const f32Base = { id: 'f32-base' } as unknown as GPURenderPipeline;
      const f16Base = { id: 'f16-base' } as unknown as GPURenderPipeline;
      const f32Spec = { id: 'f32-spec' } as unknown as GPURenderPipeline;
      const params = new Float32Array(TONEMAP_PARAMS_FLOATS);
      packTonemapParams(params, {
        dials: DEFAULT_POST_DIALS,
        whiteBalance: [1, 1, 1],
        grainSeed: 1,
      });
      const mkEncoder = (used: GPURenderPipeline[]) =>
        ({
          beginRenderPass: () => ({
            setPipeline: (p: GPURenderPipeline) => used.push(p),
            setBindGroup() {},
            draw() {},
            end() {},
          }),
        }) as unknown as GPUCommandEncoder;
      const baseOpts = {
        frameUniforms: {} as GPUBuffer,
        sceneView: {} as GPUTextureView,
        bloomView: {} as GPUTextureView,
        exposureStateBuffer: {} as GPUBuffer,
        outputView: {} as GPUTextureView,
        outputFormat: 'bgra8unorm' as GPUTextureFormat,
        params,
      };
      const mkBaseDevice = (overrides: Record<string, unknown>) =>
        ({
          features: new Set(['shader-f16']),
          createSampler: () => ({}),
          createBuffer: () => ({ destroy() {} }),
          createBindGroupLayout: () => ({}),
          createPipelineLayout: () => ({}),
          createBindGroup: () => ({}),
          queue: { writeBuffer() {} },
          ...overrides,
        }) as unknown as GPUDevice;

      // 1. Constructor shader module throw falls back to f32.
      const modCodes1: string[] = [];
      const stageModFallback = new PostToneMapStage(
        mkBaseDevice({
          createShaderModule: (d: { code: string }) => {
            modCodes1.push(d.code);
            if (d.code.startsWith('enable f16;\n')) throw new Error('f16 module fail');
            return { isF16: false };
          },
          createRenderPipeline: () => f32Base,
        }),
      );
      expect(stageModFallback.usingF16).toBe(false);
      expect(modCodes1).toHaveLength(2);
      stageModFallback.destroy();

      // 2. Sync createRenderPipeline throw on f16 falls back and retries with f32.
      const usedSync: GPURenderPipeline[] = [];
      const stageSyncFallback = new PostToneMapStage(
        mkBaseDevice({
          createShaderModule: (d: { code: string }) => ({
            isF16: d.code.startsWith('enable f16;\n'),
          }),
          createRenderPipeline: (d: GPURenderPipelineDescriptor) => {
            const mod = d.vertex.module as unknown as { isF16: boolean };
            if (mod.isF16) throw new Error('f16 pipeline rejected');
            return f32Base;
          },
        }),
      );
      stageSyncFallback.encode(mkEncoder(usedSync), baseOpts);
      expect(stageSyncFallback.usingF16).toBe(false);
      expect(usedSync).toEqual([f32Base]);
      stageSyncFallback.destroy();

      // 3. Async createRenderPipelineAsync rejection on f16 clears f16 cache and rebuilds in f32.
      const usedAsync: GPURenderPipeline[] = [];
      const stageAsyncFallback = new PostToneMapStage(
        mkBaseDevice({
          createShaderModule: (d: { code: string }) => ({
            isF16: d.code.startsWith('enable f16;\n'),
          }),
          createRenderPipeline: (d: GPURenderPipelineDescriptor) =>
            (d.vertex.module as unknown as { isF16: boolean }).isF16 ? f16Base : f32Base,
          createRenderPipelineAsync: (d: GPURenderPipelineDescriptor) =>
            (d.vertex.module as unknown as { isF16: boolean }).isF16
              ? Promise.reject(new Error('f16 spec incompatible'))
              : Promise.resolve(f32Spec),
        }),
      );
      stageAsyncFallback.encode(mkEncoder(usedAsync), baseOpts);
      expect(usedAsync[0]).toBe(f16Base);
      await stageAsyncFallback.waitForPendingPipelines();
      expect(stageAsyncFallback.usingF16).toBe(false);
      stageAsyncFallback.encode(mkEncoder(usedAsync), baseOpts);
      await stageAsyncFallback.waitForPendingPipelines();
      stageAsyncFallback.encode(mkEncoder(usedAsync), baseOpts);
      expect(usedAsync).toEqual([f16Base, f32Base, f32Spec]);
      stageAsyncFallback.destroy();
    } finally {
      if (!hadBuf || !hadStage) vi.unstubAllGlobals();
    }
  });

  it('guards all packages/render/src/**/*.wgsl @fragment shaders against f16 @location outputs (#6523)', () => {
    const renderSrc = join(import.meta.dirname, '..');
    const wgslFiles: string[] = [];
    const walk = (dir: string): void => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (ent.name.endsWith('.wgsl')) wgslFiles.push(p);
      }
    };
    walk(renderSrc);
    expect(wgslFiles.length).toBeGreaterThan(10);
    for (const file of wgslFiles) {
      const src = readFileSync(file, 'utf8');
      const fragSigs = src.match(/@fragment[\s\S]{0,160}?->[\s\S]{0,80}?\{/g) ?? [];
      for (const sig of fragSigs) {
        expect(sig, file).not.toMatch(/@location\(\d+\)\s*(?:vec[234]<\s*t?f16\s*>|t?f16\b)/);
      }
    }
  });
});
