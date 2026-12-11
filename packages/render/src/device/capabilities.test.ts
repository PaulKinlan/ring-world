// Unit tests for progressive WebGPU extension negotiation, TRANSIENT_ATTACHMENT probing,
// Immediates detection, GPU telemetry, and tree impostor transient depth usage (#4798).
import type { ObsRecord } from '@arcward/core';
import { flushAll, initObs, stopObs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImpostorAtlas } from '../trees/impostors.ts';
import {
  buildFeatureRequestAttempts,
  createTransientRenderAttachment,
  detectImmediatesSupport,
  GPU_TEXTURE_USAGE_RENDER_ATTACHMENT,
  GPU_TEXTURE_USAGE_TRANSIENT_ATTACHMENT,
  hasTransientAttachmentUsageBit,
  isTransientTextureUsage,
  probeGpuCapabilities,
  probeTransientAttachment,
  registerTransientAttachmentSupport,
  selectPreferredCompressionFormat,
  supportsTransientAttachment,
  transientAttachmentUsage,
} from './capabilities.ts';
import { createGpu } from './device.ts';

function makeMockGpuWithOptions(opts: {
  adapterFeatures: readonly string[];
  adapterLimits?: Record<string, number>;
  rejectFeatures?: readonly string[];
  validationErrorOnTransient?: boolean;
  throwOnTransient?: boolean;
}) {
  const requested: GPUFeatureName[][] = [];
  const createdTextures: GPUTextureDescriptor[] = [];
  let destroyedProbes = 0;

  const adapter = {
    features: new Set(opts.adapterFeatures),
    limits: {
      maxTextureDimension2D: 8192,
      ...(opts.adapterLimits ?? {}),
    },
    info: {
      vendor: 'apple',
      architecture: 'metal-3',
      device: 'test-m-series',
      description: 'test metal 3',
    },
    async requestDevice(desc?: GPUDeviceDescriptor): Promise<GPUDevice> {
      const req = [...(desc?.requiredFeatures ?? [])];
      requested.push(req);
      if (opts.rejectFeatures && req.some((f) => opts.rejectFeatures?.includes(f))) {
        throw new TypeError(`rejected optional feature in [${req.join(', ')}]`);
      }
      const scopes: string[] = [];
      let sawTransientError = false;
      return {
        features: new Set(req),
        limits: {
          maxTextureDimension2D: 8192,
          maxTextureArrayLayers: 256,
          maxBindGroups: 4,
          maxUniformBufferBindingSize: 65536,
          maxStorageBufferBindingSize: 134217728,
          maxBufferSize: 268435456,
          maxComputeWorkgroupStorageSize: 16384,
          maxComputeInvocationsPerWorkgroup: 256,
          ...(opts.adapterLimits ?? {}),
        },
        lost: new Promise<GPUDeviceLostInfo>(() => {}),
        addEventListener() {},
        removeEventListener() {},
        pushErrorScope(filter: string) {
          scopes.push(filter);
        },
        async popErrorScope() {
          scopes.pop();
          if (sawTransientError) {
            sawTransientError = false;
            return { message: 'TRANSIENT_ATTACHMENT rejected' } as GPUError;
          }
          return null;
        },
        createTexture(tDesc: GPUTextureDescriptor): GPUTexture {
          createdTextures.push(tDesc);
          const isTransient = (tDesc.usage & GPU_TEXTURE_USAGE_TRANSIENT_ATTACHMENT) !== 0;
          if (isTransient && opts.throwOnTransient) {
            throw new TypeError('TRANSIENT_ATTACHMENT unsupported');
          }
          if (isTransient && opts.validationErrorOnTransient) {
            sawTransientError = true;
          }
          return {
            label: tDesc.label ?? '',
            createView: () => ({}) as GPUTextureView,
            destroy() {
              if (tDesc.label === 'probe.transient-attachment') destroyedProbes++;
            },
          } as unknown as GPUTexture;
        },
        createBuffer(bDesc: GPUBufferDescriptor): GPUBuffer {
          return {
            label: bDesc.label ?? '',
            size: bDesc.size,
            destroy() {},
          } as unknown as GPUBuffer;
        },
        destroy() {},
      } as unknown as GPUDevice;
    },
  };

  const gpu = {
    async requestAdapter() {
      return adapter as unknown as GPUAdapter;
    },
  } as unknown as GPU;

  return {
    gpu,
    requested,
    createdTextures,
    getDestroyedProbes: () => destroyedProbes,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  stopObs();
});

describe('WebGPU capability negotiation and probes (#4798)', () => {
  it('negotiates texture-compression-astc, uniform-buffer-standard-layout, and texture-formats-tier1/2 with progressive fallback', async () => {
    const mock = makeMockGpuWithOptions({
      adapterFeatures: [
        'timestamp-query',
        'texture-compression-bc',
        'texture-compression-astc',
        'shader-f16',
        'uniform-buffer-standard-layout',
        'texture-formats-tier1',
        'texture-formats-tier2',
        'subgroups',
      ],
    });
    const res = await createGpu(mock.gpu);
    expect(mock.requested).toEqual([
      [
        'timestamp-query',
        'texture-compression-bc',
        'shader-f16',
        'subgroups',
        'texture-compression-astc',
        'uniform-buffer-standard-layout',
        'texture-formats-tier1',
        'texture-formats-tier2',
      ],
    ]);
    expect(res.capabilities.textureCompressionBc).toBe(true);
    expect(res.capabilities.textureCompressionAstc).toBe(true);
    expect(res.capabilities.compression).toBe('bc+astc');
    expect(res.capabilities.uniformBufferStandardLayout).toBe(true);
    expect(res.capabilities.textureFormatsTier1).toBe(true);
    expect(res.capabilities.textureFormatsTier2).toBe(true);
    expect(res.capabilities.subgroups).toBe(true);
    expect(res.capabilities.extensions).toEqual([
      'subgroups',
      'texture-compression-astc',
      'texture-formats-tier1',
      'texture-formats-tier2',
      'uniform-buffer-standard-layout',
    ]);
    expect(selectPreferredCompressionFormat(res.device)).toBe('bc');
    expect(selectPreferredCompressionFormat(res.device, 'astc')).toBe('astc');
    res.vram.detach();
  });

  it('drops optional #4798 extensions on rejection while preserving shader-f16, BC, and timestamps', async () => {
    const mock = makeMockGpuWithOptions({
      adapterFeatures: [
        'timestamp-query',
        'texture-compression-bc',
        'texture-compression-astc',
        'shader-f16',
        'uniform-buffer-standard-layout',
      ],
      rejectFeatures: ['uniform-buffer-standard-layout'],
    });
    const res = await createGpu(mock.gpu);
    expect(mock.requested).toEqual([
      [
        'timestamp-query',
        'texture-compression-bc',
        'shader-f16',
        'texture-compression-astc',
        'uniform-buffer-standard-layout',
      ],
      ['timestamp-query', 'texture-compression-bc', 'shader-f16'],
    ]);
    expect(res.features).toEqual(['shader-f16', 'texture-compression-bc', 'timestamp-query']);
    expect(res.capabilities.compression).toBe('bc');
    expect(res.capabilities.uniformBufferStandardLayout).toBe(false);
    res.vram.detach();
  });

  it('builds exact deduplicated fallback attempts for minimal and ASTC-only adapters', () => {
    expect(buildFeatureRequestAttempts(new Set())).toEqual([[]]);
    expect(buildFeatureRequestAttempts(new Set(['texture-compression-astc']))).toEqual([
      ['texture-compression-astc'],
      [],
    ]);
    expect(
      selectPreferredCompressionFormat({
        features: new Set(['texture-compression-astc']),
      } as unknown as GPUDevice),
    ).toBe('astc');
    expect(
      selectPreferredCompressionFormat({
        features: new Set<string>(),
      } as unknown as GPUDevice),
    ).toBe('none');
  });

  it('probes GPUTextureUsage.TRANSIENT_ATTACHMENT safely, caches per device, and destroys probe textures', async () => {
    expect(hasTransientAttachmentUsageBit()).toBe(false);
    expect(isTransientTextureUsage(GPU_TEXTURE_USAGE_RENDER_ATTACHMENT)).toBe(false);
    expect(
      isTransientTextureUsage(
        GPU_TEXTURE_USAGE_RENDER_ATTACHMENT | GPU_TEXTURE_USAGE_TRANSIENT_ATTACHMENT,
      ),
    ).toBe(true);

    // Without global GPUTextureUsage.TRANSIENT_ATTACHMENT, createGpu never invokes createTexture for probing.
    const noGlobal = makeMockGpuWithOptions({ adapterFeatures: [] });
    const noGlobalRes = await createGpu(noGlobal.gpu);
    expect(noGlobalRes.capabilities.transientAttachment).toBe(false);
    expect(noGlobal.createdTextures).toHaveLength(0);
    expect(transientAttachmentUsage(noGlobalRes.device)).toBe(GPU_TEXTURE_USAGE_RENDER_ATTACHMENT);
    noGlobalRes.vram.detach();

    // Stub Chrome 146+ GPUTextureUsage.TRANSIENT_ATTACHMENT = 0x20.
    vi.stubGlobal('GPUTextureUsage', {
      COPY_SRC: 0x01,
      COPY_DST: 0x02,
      TEXTURE_BINDING: 0x04,
      STORAGE_BINDING: 0x08,
      RENDER_ATTACHMENT: 0x10,
      TRANSIENT_ATTACHMENT: 0x20,
    });
    expect(hasTransientAttachmentUsageBit()).toBe(true);

    // Accepted device: 1x1 depth32float probe succeeds and is immediately destroyed; result cached.
    const supported = makeMockGpuWithOptions({ adapterFeatures: [] });
    const supRes = await createGpu(supported.gpu);
    expect(supRes.capabilities.transientAttachment).toBe(true);
    expect(supRes.capabilities.extensions).toContain('transient-attachment');
    expect(supported.createdTextures).toHaveLength(1);
    expect(supported.createdTextures[0]?.usage).toBe(0x30);
    expect(supported.getDestroyedProbes()).toBe(1);
    expect(await probeTransientAttachment(supRes.device)).toBe(true);
    expect(supported.createdTextures).toHaveLength(1); // cached, no second probe
    expect(transientAttachmentUsage(supRes.device)).toBe(0x30);

    // Helper creates RENDER_ATTACHMENT | TRANSIENT_ATTACHMENT exclusively (no sampling/copy bits).
    const att = createTransientRenderAttachment(supRes.device, {
      label: 'scratch depth',
      size: [64, 64, 1],
      format: 'depth32float',
    });
    expect(att.label).toBe('scratch depth');
    expect(supported.createdTextures[1]?.usage).toBe(0x30);
    supRes.vram.detach();

    // Validation-rejected device falls back cleanly to RENDER_ATTACHMENT (0x10).
    const rejected = makeMockGpuWithOptions({
      adapterFeatures: [],
      validationErrorOnTransient: true,
    });
    const rejRes = await createGpu(rejected.gpu);
    expect(rejRes.capabilities.transientAttachment).toBe(false);
    expect(supportsTransientAttachment(rejRes.device)).toBe(false);
    expect(transientAttachmentUsage(rejRes.device)).toBe(0x10);
    rejRes.vram.detach();

    // Exception-throwing device also falls back cleanly to RENDER_ATTACHMENT (0x10).
    const throwing = makeMockGpuWithOptions({
      adapterFeatures: [],
      throwOnTransient: true,
    });
    const throwRes = await createGpu(throwing.gpu);
    expect(throwRes.capabilities.transientAttachment).toBe(false);
    expect(transientAttachmentUsage(throwRes.device)).toBe(0x10);
    throwRes.vram.detach();
  });

  it('probes WebGPU Immediates (maxImmediateSize + setImmediateData) and emits bounded obs.event("gpu") fields', async () => {
    expect(detectImmediatesSupport(null, null)).toEqual({
      supported: false,
      maxImmediateSize: 0,
      renderPass: false,
      computePass: false,
    });

    vi.stubGlobal('GPURenderPassEncoder', {
      prototype: { setImmediateData() {} },
    });
    vi.stubGlobal('GPUComputePassEncoder', {
      prototype: { setImmediateData() {} },
    });

    const records: ObsRecord[] = [];
    const ch = new MessageChannel();
    ch.port1.onmessage = (e: MessageEvent<{ records?: ObsRecord[] }>) => {
      if (e.data.records) records.push(...e.data.records);
    };
    initObs({ thread: 'render', port: ch.port2, dev: false });

    const mock = makeMockGpuWithOptions({
      adapterFeatures: ['texture-compression-astc', 'uniform-buffer-standard-layout', 'subgroups'],
      adapterLimits: { maxImmediateSize: 64 },
    });
    const res = await createGpu(mock.gpu);
    flushAll();
    await vi.waitFor(() => {
      expect(records.some((r) => r.k === 'event' && r.n === 'gpu')).toBe(true);
    });

    expect(res.capabilities.immediates).toEqual({
      supported: true,
      maxImmediateSize: 64,
      renderPass: true,
      computePass: true,
    });
    expect(res.info.maxImmediateSize).toBe('64');
    expect(res.capabilities.extensions).toEqual([
      'immediates',
      'subgroups',
      'texture-compression-astc',
      'uniform-buffer-standard-layout',
    ]);

    const gpuEvent = records.find((r) => r.k === 'event' && r.n === 'gpu');
    expect(gpuEvent).toBeDefined();
    const d = (gpuEvent as Extract<ObsRecord, { k: 'event' }>).d ?? {};
    expect(d.extensions).toBe(
      'immediates,subgroups,texture-compression-astc,uniform-buffer-standard-layout',
    );
    expect(d.transientAttachment).toBe(false);
    expect(d.immediates).toBe(true);
    expect(d.maxImmediateSize).toBe(64);
    res.vram.detach();
    ch.port1.close();
    ch.port2.close();

    // Direct probeGpuCapabilities works with null/partial objects too.
    expect(probeGpuCapabilities(null, null, false).compression).toBe('none');
  });

  it('uses TRANSIENT_ATTACHMENT on ImpostorAtlas bake depth when supported and falls back otherwise', async () => {
    const createdByDevice = (transient: boolean) => {
      const descriptors: GPUTextureDescriptor[] = [];
      const device = {
        limits: { maxTextureArrayLayers: 256 },
        createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBindGroup: () => ({}) as GPUBindGroup,
        createShaderModule: () => ({}) as GPUShaderModule,
        createRenderPipeline: () => ({}) as GPURenderPipeline,
        createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
        createTexture: (desc: GPUTextureDescriptor) => {
          descriptors.push(desc);
          return {
            label: desc.label ?? '',
            createView: () => ({}) as GPUTextureView,
            destroy() {},
          } as unknown as GPUTexture;
        },
      } as unknown as GPUDevice;
      registerTransientAttachmentSupport(device, transient);
      return { device, descriptors };
    };

    const speciesBuf = {} as GPUBuffer;

    const withTransient = createdByDevice(true);
    const atlasA = await ImpostorAtlas.create(withTransient.device, speciesBuf);
    const depthDescA = withTransient.descriptors.find((d) => d.label === 'impostor bake depth');
    expect(depthDescA?.usage).toBe(
      GPU_TEXTURE_USAGE_RENDER_ATTACHMENT | GPU_TEXTURE_USAGE_TRANSIENT_ATTACHMENT,
    );
    atlasA.destroy();

    const withoutTransient = createdByDevice(false);
    const atlasB = await ImpostorAtlas.create(withoutTransient.device, speciesBuf);
    const depthDescB = withoutTransient.descriptors.find((d) => d.label === 'impostor bake depth');
    expect(depthDescB?.usage).toBe(GPU_TEXTURE_USAGE_RENDER_ATTACHMENT);
    atlasB.destroy();
  });
});
