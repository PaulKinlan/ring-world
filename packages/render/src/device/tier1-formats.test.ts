// Pure-Node unit tests for progressive WebGPU `texture-formats-tier1` compact storage formats
// across device capability selection, BloomPyramid, ResolvePass bloom seed, ReflectionProbe,
// SsrEngine wetOpaque, CloudShadowMap, HifiTargets, and AmbientPass direct r8unorm (#4798).
import { emptyViewState, type FrameContext, RENDER_TARGETS, type RingSpec } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AmbientPass, buildGtaoShaderWgsl } from '../ambient/pass.ts';
import { buildCloudShadowComputeWgsl, CloudShadowMap } from '../clouds/shadowmap.ts';
import { bloomSeedChannel, setResolveBloomSeedEnabled } from '../frame/bloom-seed.ts';
import type { HifiFrameTargets } from '../frame/hifi-hooks.ts';
import { formatBytesPerPixel, HifiTargets, targetUsageForSpec } from '../frame/hifi-targets.ts';
import { BloomPyramid, buildBloomWgsl } from '../post/bloom.ts';
import { buildProbeWgsl, PROBE_MIPS, PROBE_SIZE, ReflectionProbe } from '../reflections/probe.ts';
import { buildSsrWgsl, SsrEngine } from '../reflections/ssr.ts';
import { buildResolveSeedWgsl, ResolvePass } from '../resolve/pass.ts';
import {
  isTier1StorageFormatsEnabled,
  MAX_RG11B10_FLOAT,
  selectHdrRgbStorageFormat,
  selectRgFloatStorageFormat,
  selectScalarFloatStorageFormat,
  setTier1StorageFormatsEnabled,
  supportsR8UnormStorage,
  supportsTextureFormatsTier1,
} from './capabilities.ts';
import { registerDeviceSubgroupInfo } from './device.ts';
import { estimateTextureBytes } from './vram.ts';

afterEach(() => {
  setTier1StorageFormatsEnabled(true);
  setResolveBloomSeedEnabled(true);
  vi.unstubAllGlobals();
});

function makeMockDevice(
  opts: {
    features?: readonly string[];
    minSubgroup?: number;
    failStorageFormat?: GPUTextureFormat;
  } = {},
) {
  const features = new Set(opts.features ?? []);
  const textures: GPUTextureDescriptor[] = [];
  const buffers: GPUBufferDescriptor[] = [];
  const shaders: Array<{ label: string; code: string }> = [];
  const bgls: GPUBindGroupLayoutDescriptor[] = [];
  const pipelines: Array<{ label: string; entryPoint: string }> = [];

  const device = {
    features,
    createSampler: () => ({}),
    createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
      bgls.push(desc);
      if (opts.failStorageFormat) {
        for (const e of desc.entries) {
          if (e.storageTexture?.format === opts.failStorageFormat) {
            throw new Error(`simulated unsupported storage format: ${opts.failStorageFormat}`);
          }
        }
      }
      return { label: desc.label ?? '' };
    },
    createPipelineLayout: (desc: GPUPipelineLayoutDescriptor) => ({ label: desc.label ?? '' }),
    createShaderModule: (desc: GPUShaderModuleDescriptor) => {
      const m = { label: desc.label ?? '', code: desc.code };
      shaders.push(m);
      return m;
    },
    createComputePipeline: (desc: GPUComputePipelineDescriptor) => {
      const p = { label: desc.label ?? '', entryPoint: desc.compute.entryPoint ?? '' };
      pipelines.push(p);
      return p;
    },
    createComputePipelineAsync: async (desc: GPUComputePipelineDescriptor) => {
      const p = { label: desc.label ?? '', entryPoint: desc.compute.entryPoint ?? '' };
      pipelines.push(p);
      return p;
    },
    createRenderPipeline: (desc: GPURenderPipelineDescriptor) => ({ label: desc.label ?? '' }),
    createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => ({
      label: desc.label ?? '',
    }),
    createBindGroup: (desc: GPUBindGroupDescriptor) => ({
      label: desc.label ?? '',
      entries: [...desc.entries],
    }),
    createTexture: (desc: GPUTextureDescriptor) => {
      textures.push(desc);
      const sz = desc.size as { width: number; height?: number };
      return {
        label: desc.label ?? '',
        width: sz.width,
        height: sz.height ?? 1,
        format: desc.format,
        usage: desc.usage,
        createView: (vd?: GPUTextureViewDescriptor) => ({ label: vd?.label ?? desc.label ?? '' }),
        destroy() {},
      };
    },
    createBuffer: (desc: GPUBufferDescriptor) => {
      buffers.push(desc);
      return { label: desc.label ?? '', size: desc.size, destroy() {} };
    },
    queue: {
      writeBuffer() {},
      writeTexture() {},
    },
  } as unknown as GPUDevice;

  if (opts.minSubgroup !== undefined) {
    registerDeviceSubgroupInfo(device, opts.minSubgroup, 32);
  }
  return { device, textures, buffers, shaders, bgls, pipelines };
}

describe('WebGPU texture-formats-tier1 capability selection (#4798)', () => {
  it('selects compact storage formats on tier-1 devices, honors wgslLanguageFeatures, and toggles cleanly', () => {
    expect(MAX_RG11B10_FLOAT).toBe(64512);
    expect(isTier1StorageFormatsEnabled()).toBe(true);
    expect(formatBytesPerPixel('rg11b10ufloat')).toBe(4);

    const tier1 = { features: new Set(['texture-formats-tier1']) } as unknown as GPUDevice;
    const baseline = { features: new Set(['shader-f16']) } as unknown as GPUDevice;

    expect(supportsTextureFormatsTier1(null)).toBe(false);
    expect(supportsTextureFormatsTier1(baseline)).toBe(false);
    expect(supportsTextureFormatsTier1(tier1)).toBe(true);

    expect(selectHdrRgbStorageFormat(tier1)).toBe('rg11b10ufloat');
    expect(selectHdrRgbStorageFormat(baseline)).toBe('rgba16float');
    expect(selectRgFloatStorageFormat(tier1)).toBe('rg16float');
    expect(selectRgFloatStorageFormat(baseline)).toBe('rgba16float');
    expect(selectScalarFloatStorageFormat(tier1)).toBe('r16float');
    expect(selectScalarFloatStorageFormat(baseline)).toBe('rgba16float');
    expect(supportsR8UnormStorage(tier1)).toBe(true);
    expect(supportsR8UnormStorage(baseline)).toBe(false);

    // Global A/B benchmark toggle cleanly forces baseline formats.
    setTier1StorageFormatsEnabled(false);
    expect(isTier1StorageFormatsEnabled()).toBe(false);
    expect(supportsTextureFormatsTier1(tier1)).toBe(false);
    expect(selectHdrRgbStorageFormat(tier1)).toBe('rgba16float');
    expect(selectRgFloatStorageFormat(tier1)).toBe('rgba16float');
    expect(supportsR8UnormStorage(tier1)).toBe(false);
    setTier1StorageFormatsEnabled(true);

    // In browsers exposing navigator.gpu.wgslLanguageFeatures, require `texture_formats_tier1`.
    vi.stubGlobal('navigator', { gpu: { wgslLanguageFeatures: new Set<string>() } });
    expect(supportsTextureFormatsTier1(tier1)).toBe(false);
    vi.stubGlobal('navigator', {
      gpu: { wgslLanguageFeatures: new Set(['texture_formats_tier1']) },
    });
    expect(supportsTextureFormatsTier1(tier1)).toBe(true);
  });
});

describe('BloomPyramid, ResolvePass seed, ReflectionProbe, SsrEngine, and CloudShadowMap tier-1 formats (#4798)', () => {
  it('switches BloomPyramid mips to rg11b10ufloat (-50% VRAM) with 64512 clamp and graceful fallback', () => {
    for (const f16 of [false, true]) {
      for (const sg of [false, true]) {
        const wgsl = buildBloomWgsl(f16, sg, 'rg11b10ufloat');
        expect(wgsl).toContain('var dstTex: texture_storage_2d<rg11b10ufloat, write>;');
        expect(wgsl).toContain('const MAX_FP16: vec3<f32> = vec3<f32>(64512.0);');
        expect(wgsl).not.toContain('enable texture_formats_tier1;');
      }
    }

    const tier1 = makeMockDevice({
      features: ['shader-f16', 'subgroups', 'texture-formats-tier1'],
      minSubgroup: 32,
    });
    const base = makeMockDevice({ features: ['shader-f16', 'subgroups'], minSubgroup: 32 });
    const pTier1 = new BloomPyramid(tier1.device);
    const pBase = new BloomPyramid(base.device);
    expect(pTier1.storageFormat).toBe('rg11b10ufloat');
    expect(pBase.storageFormat).toBe('rgba16float');
    pTier1.ensure(2560, 1440);
    pBase.ensure(2560, 1440);
    expect(tier1.textures.every((t) => t.format === 'rg11b10ufloat')).toBe(true);
    expect(base.textures.every((t) => t.format === 'rgba16float')).toBe(true);
    const bytesTier1 = tier1.textures.reduce((s, d) => s + estimateTextureBytes(d), 0);
    const bytesBase = base.textures.reduce((s, d) => s + estimateTextureBytes(d), 0);
    expect(bytesTier1).toBe(bytesBase / 2);
    pTier1.destroy();
    pBase.destroy();

    // Driver rejection of rg11b10ufloat falls back gracefully to rgba16float.
    const reject = makeMockDevice({
      features: ['texture-formats-tier1'],
      failStorageFormat: 'rg11b10ufloat',
    });
    const pReject = new BloomPyramid(reject.device);
    expect(pReject.storageFormat).toBe('rgba16float');
    pReject.destroy();
  });

  it('switches ResolvePass bloomSeedOut to rg11b10ufloat while keeping historyOut rgba16float', async () => {
    for (const f16 of [false, true]) {
      const wgsl = buildResolveSeedWgsl(f16, 'rg11b10ufloat');
      expect(wgsl).toContain('var historyOut: texture_storage_2d<rgba16float, write>;');
      expect(wgsl).toContain('var bloomSeedOut: texture_storage_2d<rg11b10ufloat, write>;');
      expect(wgsl).toContain('const SEED_MAX_FP16: vec3<f32> = vec3<f32>(64512.0);');
    }

    const ring = ringSpecFromSeed(1n, 'tier1-seed', presets.orbital).spec;
    const mock = makeMockDevice({
      features: ['shader-f16', 'subgroups', 'texture-formats-tier1'],
      minSubgroup: 32,
    });
    const pass = new ResolvePass({ taa: true });
    await pass.init(mock.device, ring);
    expect(pass.bloomSeedFormat).toBe('rg11b10ufloat');
    const ch = bloomSeedChannel(mock.device);
    ch.consumers = 1;
    const fakeView = {} as GPUTextureView;
    const writeTex = { usage: 0x08 | 0x04, createView: () => fakeView } as unknown as GPUTexture;
    const enc = {
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      }),
    } as unknown as GPUCommandEncoder;
    const ctx = {
      device: mock.device,
      encoder: enc,
      colorView: fakeView,
      depthView: fakeView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      quality: 'high',
      ring,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 0 },
      timeS: 0,
      targets: {
        internalWidth: 1280,
        internalHeight: 720,
        outputWidth: 1280,
        outputHeight: 720,
        views: { history: fakeView, motion: fakeView },
        textures: {},
        historyWrite: fakeView,
        historyWriteTexture: writeTex,
        requestDepthCopy() {},
      } as unknown as HifiFrameTargets,
    } as FrameContext;
    // Frame 0 resets history; Frame 1 triggers csResolveSeed allocation.
    pass.encode(ctx);
    pass.encode(ctx);
    await pass.waitForPendingPipelines();
    const seedTex = mock.textures.find((t) => t.label === 'resolve.bloom.seed');
    expect(seedTex?.format).toBe('rg11b10ufloat');
    pass.destroy();
  });

  it('switches ReflectionProbe and SsrEngine wetOpaque to rg11b10ufloat while keeping water SSR rgba16float', () => {
    const probeWgsl = buildProbeWgsl('rg11b10ufloat');
    expect(probeWgsl).toContain('var dstMip: texture_storage_2d<rg11b10ufloat, write>;');
    expect(probeWgsl).toContain('64512.0');
    expect(probeWgsl).not.toContain('65504.0');

    const ssrWgsl = buildSsrWgsl(true, 'rg11b10ufloat');
    expect(ssrWgsl).toContain('var rawOut: texture_storage_2d<rg11b10ufloat, write>;');
    expect(ssrWgsl).toContain('64512.0');
    expect(ssrWgsl).not.toContain('65504.0');

    const tier1 = makeMockDevice({
      features: ['shader-f16', 'subgroups', 'texture-formats-tier1'],
      minSubgroup: 32,
    });
    const probe = new ReflectionProbe(tier1.device);
    expect(probe.format).toBe('rg11b10ufloat');
    const probeDesc = tier1.textures.find((t) => t.label === 'reflections.probe');
    expect(probeDesc?.format).toBe('rg11b10ufloat');
    expect(probeDesc?.mipLevelCount).toBe(PROBE_MIPS);
    expect(probeDesc?.size).toEqual({ width: PROBE_SIZE, height: PROBE_SIZE });
    expect(estimateTextureBytes(probeDesc as GPUTextureDescriptor)).toBe(349_184);
    probe.destroy();

    const ssr = new SsrEngine(tier1.device);
    expect(ssr.wetOpaqueFormat).toBe('rg11b10ufloat');
    const fakeView = {} as GPUTextureView;
    ssr.prepare({
      frameUniforms: {} as GPUBuffer,
      sceneCopyView: fakeView,
      depthView: fakeView,
      waterSurfaceView: fakeView,
      waterDepthView: null,
      normalRoughnessView: fakeView,
      motionView: null,
      probeView: fakeView,
      probeSampler: {} as GPUSampler,
      sceneWidth: 1280,
      sceneHeight: 720,
      quality: 'high',
      waterHeightCamRelM: 0,
      ringRadiusM: 1e6,
      waterRoughness: 0.02,
      maxTraceDistM: 1000,
      probeOnly: false,
      temporalAlpha: 0.8,
      resetHistory: false,
      frameIndex: 0,
      enableWetOpaque: true,
    });
    expect(tier1.textures.find((t) => t.label === 'reflections.wetOpaque')?.format).toBe(
      'rg11b10ufloat',
    );
    expect(tier1.textures.find((t) => t.label === 'reflections.raw')?.format).toBe('rgba16float');
    expect(tier1.textures.find((t) => t.label === 'reflections.history0')?.format).toBe(
      'rgba16float',
    );
    expect(tier1.textures.find((t) => t.label === 'reflections.hiz')?.format).toBe('r32float');
    ssr.destroy();

    // Driver rejection falls back cleanly to rgba16float on both probe & wetOpaque.
    const reject = makeMockDevice({
      features: ['texture-formats-tier1'],
      failStorageFormat: 'rg11b10ufloat',
    });
    const probeFb = new ReflectionProbe(reject.device);
    const ssrFb = new SsrEngine(reject.device);
    expect(probeFb.format).toBe('rgba16float');
    expect(ssrFb.wetOpaqueFormat).toBe('rgba16float');
    probeFb.destroy();
    ssrFb.destroy();
  });

  it('switches CloudShadowMap to rg16float (-50% VRAM, bit-exact fp16 .rg) with graceful fallback', () => {
    const wgsl = buildCloudShadowComputeWgsl('rg16float');
    expect(wgsl).toContain('var outShadow: texture_storage_2d<rg16float, write>;');

    const tier1 = makeMockDevice({ features: ['texture-formats-tier1'] });
    const shadow = new CloudShadowMap(tier1.device, { size: 256 });
    expect(shadow.format).toBe('rg16float');
    const enc = {
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      }),
    } as unknown as GPUCommandEncoder;
    const fakeNoise = {
      shapeView: {} as GPUTextureView,
      weatherView: {} as GPUTextureView,
      repeatSampler: {} as GPUSampler,
      clampSampler: {} as GPUSampler,
      centreRelS: 0,
      centreRelU: 0,
      weatherExtentM: 40_000,
      activeWeatherExtentM: 40_000,
      weatherUpdates: 0,
    };
    shadow.encode(enc, {
      noise: fakeNoise as never,
      layer: { baseM: 1500, topM: 3500, coverage: 0.5, density: 1 },
      level: 'hero',
      sunDir: [0, 0, 1],
      enabled: true,
      camAbsSM: 0,
      camUM: 0,
      camHM: 0,
      shapeOffsetU: 0,
      shapeOffsetV: 0,
    });
    const texDesc = tier1.textures.find((t) => t.label === 'clouds shadow map 256');
    expect(texDesc?.format).toBe('rg16float');
    expect(estimateTextureBytes(texDesc as GPUTextureDescriptor)).toBe(256 * 256 * 4);
    shadow.destroy();

    const reject = makeMockDevice({
      features: ['texture-formats-tier1'],
      failStorageFormat: 'rg16float',
    });
    const shadowFb = new CloudShadowMap(reject.device, { size: 128 });
    expect(shadowFb.format).toBe('rgba16float');
    shadowFb.destroy();
  });

  it('grants STORAGE_BINDING to HifiTargets r8unorm ambient and fuses direct r8unorm output in AmbientPass', async () => {
    const gtaoDirect = buildGtaoShaderWgsl(true, true);
    expect(gtaoDirect).toContain(
      '@group(0) @binding(8) var ambientOut: texture_storage_2d<r8unorm, write>;',
    );
    expect(gtaoDirect).toContain('textureStore(ambientOut, coord, vec4<f32>(1.0, 0.0, 0.0, 1.0));');
    expect(gtaoDirect).toContain(
      'textureStore(ambientOut, coord, vec4<f32>(outAo, 0.0, 0.0, 1.0));',
    );

    const tier1 = makeMockDevice({ features: ['shader-f16', 'texture-formats-tier1'] });
    const baseline = makeMockDevice({ features: ['shader-f16'] });
    expect((targetUsageForSpec(RENDER_TARGETS.ambient, tier1.device) & 0x08) !== 0).toBe(true);
    expect((targetUsageForSpec(RENDER_TARGETS.ambient, baseline.device) & 0x08) !== 0).toBe(false);
    expect((targetUsageForSpec(RENDER_TARGETS.motion, tier1.device) & 0x08) !== 0).toBe(false);

    const targets = new HifiTargets();
    targets.ensure(tier1.device, 'hero', 1920, 1080, 1920, 1080);
    expect(((targets.frame.textures.ambient?.usage ?? 0) & 0x08) !== 0).toBe(true);

    const ring: RingSpec = ringSpecFromSeed(1n, 'tier1-ambient', presets.orbital).spec;
    const pass = new AmbientPass();
    await pass.init(tier1.device, ring);
    expect(pass.supportsDirectR8Storage).toBe(true);

    const dispatches: string[] = [];
    let copyCalls = 0;
    let renderPasses = 0;
    const encoder = {
      beginComputePass: () => {
        let curPipe = '';
        return {
          setPipeline: (p: { label?: string }) => {
            curPipe = p?.label ?? '';
          },
          setBindGroup() {},
          dispatchWorkgroups: () => {
            dispatches.push(curPipe);
          },
          end() {},
        };
      },
      beginRenderPass: () => {
        renderPasses++;
        return {
          setViewport() {},
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        };
      },
      copyBufferToTexture: () => {
        copyCalls++;
      },
    } as unknown as GPUCommandEncoder;

    const fakeView = {} as GPUTextureView;
    const ctx: FrameContext = {
      device: tier1.device,
      encoder,
      colorView: fakeView,
      depthView: fakeView,
      frameUniforms: {} as GPUBuffer,
      width: 1920,
      height: 1080,
      quality: 'high',
      ring,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 0 },
      timeS: 0,
      targets: targets.frame,
    };

    pass.encode(ctx);
    expect(pass.lastUsedDirectR8Storage).toBe(true);
    expect(dispatches).toEqual(['ambient csGtao', 'ambient csTemporalBilateral.r8']);
    expect(copyCalls).toBe(0);
    expect(renderPasses).toBe(0);
    expect(tier1.buffers.some((b) => b.label === 'ambient r8 pack stage')).toBe(false);

    // Steady-state second frame allocates zero new textures or stage buffers.
    const texCountAfter1 = tier1.textures.length;
    dispatches.length = 0;
    pass.encode(ctx);
    expect(tier1.textures.length).toBe(texCountAfter1);
    expect(dispatches).toEqual(['ambient csGtao', 'ambient csTemporalBilateral.r8']);

    // External COPY_DST-only target (without STORAGE_BINDING) cleanly falls back to csPackR8 + copyBufferToTexture.
    const copyOnlyTex = {
      width: 960,
      height: 540,
      usage: 0x02 | 0x10,
    } as unknown as GPUTexture;
    dispatches.length = 0;
    pass.setExternalInputs({
      depthView: fakeView,
      normalRoughnessView: fakeView,
      motionView: fakeView,
      ambientView: fakeView,
      ambientTexture: copyOnlyTex,
    });
    pass.encode(ctx);
    expect(pass.lastUsedDirectR8Storage).toBe(false);
    expect(dispatches).toEqual([
      'ambient csGtao',
      'ambient csTemporalBilateral',
      'ambient csPackR8',
    ]);
    expect(copyCalls).toBe(1);
    expect(renderPasses).toBe(0);

    pass.destroy();
    targets.destroy();
  });
});
