// Unit tests for WebGPU adapter feature negotiation in createGpu (#1088).
import { obs, stopObs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createGpu,
  deviceSubgroupInfo,
  featureLevelOf,
  NoWebGpuError,
  registerDeviceFeatureLevel,
} from './device.ts';

function makeMockGpu(adapterFeatures: readonly string[]) {
  const requested: GPUFeatureName[][] = [];
  const adapter = {
    features: new Set(adapterFeatures),
    info: { vendor: 'test', architecture: 'test', device: 'test', description: 'test' },
    async requestDevice(desc?: GPUDeviceDescriptor): Promise<GPUDevice> {
      const req = [...(desc?.requiredFeatures ?? [])];
      requested.push(req);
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
        },
        lost: new Promise<GPUDeviceLostInfo>(() => {}),
        addEventListener() {},
        removeEventListener() {},
        createTexture(tDesc: GPUTextureDescriptor): GPUTexture {
          return { label: tDesc.label ?? '', destroy() {} } as unknown as GPUTexture;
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
  return { gpu, requested };
}

afterEach(() => {
  vi.restoreAllMocks();
  stopObs();
});

describe('createGpu feature negotiation', () => {
  it('keeps adapter identity local while reporting bounded vendor and capabilities', async () => {
    const event = vi.spyOn(obs, 'event');
    const { info } = await createGpu(makeMockGpu([]).gpu);
    expect(info.description).toBe('test');
    const data = event.mock.calls.find(([name]) => name === 'gpu')?.[1];
    expect(data).toMatchObject({ vendor: 'unknown', isSoftware: false, maxBindGroups: '4' });
    expect(JSON.stringify(data)).not.toContain('test');
    for (const key of ['device', 'architecture', 'description']) {
      expect(data).not.toHaveProperty(key);
    }
  });

  it('requests texture-compression-bc and timestamp-query whenever the adapter supports them (#1088)', async () => {
    const { gpu, requested } = makeMockGpu(['timestamp-query', 'texture-compression-bc']);
    const result = await createGpu(gpu);
    expect(requested).toEqual([['timestamp-query', 'texture-compression-bc']]);
    expect(result.timestamps).toBe(true);
    expect(result.features).toEqual(['texture-compression-bc', 'timestamp-query']);
  });

  it('requests only supported features when adapter lacks BC compression or timestamps', async () => {
    const bcOnly = makeMockGpu(['texture-compression-bc']);
    const bcRes = await createGpu(bcOnly.gpu);
    expect(bcOnly.requested).toEqual([['texture-compression-bc']]);
    expect(bcRes.timestamps).toBe(false);
    expect(bcRes.features).toEqual(['texture-compression-bc']);

    const minimal = makeMockGpu([]);
    const minRes = await createGpu(minimal.gpu);
    expect(minimal.requested).toEqual([[]]);
    expect(minRes.timestamps).toBe(false);
    expect(minRes.features).toEqual([]);
  });

  it('throws NoWebGpuError when navigator.gpu is missing', async () => {
    await expect(createGpu(undefined)).rejects.toBeInstanceOf(NoWebGpuError);
  });

  it('handles adapters without adapter.info and null requestDevice cleanly (#1913)', async () => {
    const adapterNoInfo = {
      features: new Set<string>(),
      info: undefined,
      async requestDevice(): Promise<GPUDevice> {
        return {
          features: new Set<string>(),
          limits: { maxTextureDimension2D: 4096 },
          lost: new Promise<GPUDeviceLostInfo>(() => {}),
          addEventListener() {},
          removeEventListener() {},
          createTexture: () => ({ destroy() {} }),
          createBuffer: () => ({ destroy() {} }),
          destroy() {},
        } as unknown as GPUDevice;
      },
    };
    const res = await createGpu({
      async requestAdapter() {
        return adapterNoInfo as unknown as GPUAdapter;
      },
    } as unknown as GPU);
    expect(res.info.vendor).toBe('');
    expect(res.info.architecture).toBe('');
    expect(res.info.maxTextureDimension2D).toBe('4096');
    res.vram.detach();

    const adapterNullDevice = {
      features: new Set<string>(),
      async requestDevice() {
        return null;
      },
    };
    await expect(
      createGpu({
        async requestAdapter() {
          return adapterNullDevice as unknown as GPUAdapter;
        },
      } as unknown as GPU),
    ).rejects.toBeInstanceOf(NoWebGpuError);
  });

  it('requests shader-f16 optionally when supported and falls back cleanly if requestDevice rejects it', async () => {
    const withF16 = makeMockGpu(['timestamp-query', 'texture-compression-bc', 'shader-f16']);
    const f16Res = await createGpu(withF16.gpu);
    expect(withF16.requested).toEqual([
      ['timestamp-query', 'texture-compression-bc', 'shader-f16'],
    ]);
    expect(f16Res.features).toEqual(['shader-f16', 'texture-compression-bc', 'timestamp-query']);
    f16Res.vram.detach();

    const withoutF16 = makeMockGpu(['timestamp-query']);
    const noF16Res = await createGpu(withoutF16.gpu);
    expect(withoutF16.requested).toEqual([['timestamp-query']]);
    expect(noF16Res.features).toEqual(['timestamp-query']);
    noF16Res.vram.detach();

    const fallbackCalls: GPUFeatureName[][] = [];
    const fallbackAdapter = {
      features: new Set(['timestamp-query', 'texture-compression-bc', 'shader-f16']),
      info: { vendor: 'test', architecture: 'test', device: 'test', description: 'test' },
      async requestDevice(desc?: GPUDeviceDescriptor): Promise<GPUDevice> {
        const req = [...(desc?.requiredFeatures ?? [])];
        fallbackCalls.push(req);
        if (req.includes('shader-f16')) {
          throw new TypeError('shader-f16 rejected');
        }
        return {
          features: new Set(req),
          limits: { maxTextureDimension2D: 8192 },
          lost: new Promise<GPUDeviceLostInfo>(() => {}),
          addEventListener() {},
          removeEventListener() {},
          createTexture: () => ({ destroy() {} }),
          createBuffer: () => ({ destroy() {} }),
          destroy() {},
        } as unknown as GPUDevice;
      },
    };
    const fbRes = await createGpu({
      async requestAdapter() {
        return fallbackAdapter as unknown as GPUAdapter;
      },
    } as unknown as GPU);
    expect(fallbackCalls).toEqual([
      ['timestamp-query', 'texture-compression-bc', 'shader-f16'],
      ['timestamp-query', 'texture-compression-bc'],
    ]);
    expect(fbRes.timestamps).toBe(true);
    expect(fbRes.features).toEqual(['texture-compression-bc', 'timestamp-query']);
    fbRes.vram.detach();
  });

  it('falls back to minimal features when optional features reject and derives timestamps from granted device.features', async () => {
    const calls: GPUFeatureName[][] = [];
    const adapter = {
      features: new Set(['timestamp-query', 'texture-compression-bc', 'shader-f16']),
      info: { vendor: 'test', architecture: 'test', device: 'test', description: 'test' },
      async requestDevice(desc?: GPUDeviceDescriptor): Promise<GPUDevice> {
        const req = [...(desc?.requiredFeatures ?? [])];
        calls.push(req);
        if (req.length > 0) {
          throw new TypeError('optional features rejected');
        }
        return {
          features: new Set<string>(),
          limits: { maxTextureDimension2D: 8192 },
          lost: new Promise<GPUDeviceLostInfo>(() => {}),
          addEventListener() {},
          removeEventListener() {},
          createTexture: () => ({ destroy() {} }),
          createBuffer: () => ({ destroy() {} }),
          destroy() {},
        } as unknown as GPUDevice;
      },
    };
    const res = await createGpu({
      async requestAdapter() {
        return adapter as unknown as GPUAdapter;
      },
    } as unknown as GPU);
    expect(calls).toEqual([
      ['timestamp-query', 'texture-compression-bc', 'shader-f16'],
      ['timestamp-query', 'texture-compression-bc'],
      [],
    ]);
    expect(res.timestamps).toBe(false);
    expect(res.features).toEqual([]);
    res.vram.detach();
  });

  it('requests subgroups optionally when supported, records subgroup size bounds, and falls back without losing shader-f16 (#4722)', async () => {
    const requested: GPUFeatureName[][] = [];
    const adapterWithSubgroups = {
      features: new Set(['timestamp-query', 'shader-f16', 'subgroups']),
      info: {
        vendor: 'apple',
        architecture: 'metal-3',
        device: '',
        description: '',
        subgroupMinSize: 32,
        subgroupMaxSize: 32,
      },
      async requestDevice(desc?: GPUDeviceDescriptor): Promise<GPUDevice> {
        const req = [...(desc?.requiredFeatures ?? [])];
        requested.push(req);
        return {
          features: new Set(req),
          limits: { maxTextureDimension2D: 8192 },
          lost: new Promise<GPUDeviceLostInfo>(() => {}),
          addEventListener() {},
          removeEventListener() {},
          createTexture: () => ({ destroy() {} }),
          createBuffer: () => ({ destroy() {} }),
          destroy() {},
        } as unknown as GPUDevice;
      },
    };
    const okRes = await createGpu({
      async requestAdapter() {
        return adapterWithSubgroups as unknown as GPUAdapter;
      },
    } as unknown as GPU);
    expect(requested).toEqual([['timestamp-query', 'shader-f16', 'subgroups']]);
    expect(okRes.features).toEqual(['shader-f16', 'subgroups', 'timestamp-query']);
    expect(okRes.info.subgroupMinSize).toBe('32');
    expect(okRes.info.subgroupMaxSize).toBe('32');
    expect(deviceSubgroupInfo(okRes.device)).toEqual({ minSize: 32, maxSize: 32 });
    okRes.vram.detach();

    const fallbackCalls: GPUFeatureName[][] = [];
    const rejectSubgroupsAdapter = {
      features: new Set(['timestamp-query', 'shader-f16', 'subgroups']),
      info: {
        vendor: 'test',
        architecture: 'test',
        device: '',
        description: '',
        subgroupMinSize: 32,
        subgroupMaxSize: 32,
      },
      async requestDevice(desc?: GPUDeviceDescriptor): Promise<GPUDevice> {
        const req = [...(desc?.requiredFeatures ?? [])];
        fallbackCalls.push(req);
        if (req.includes('subgroups')) {
          throw new TypeError('subgroups rejected');
        }
        return {
          features: new Set(req),
          limits: { maxTextureDimension2D: 8192 },
          lost: new Promise<GPUDeviceLostInfo>(() => {}),
          addEventListener() {},
          removeEventListener() {},
          createTexture: () => ({ destroy() {} }),
          createBuffer: () => ({ destroy() {} }),
          destroy() {},
        } as unknown as GPUDevice;
      },
    };
    const fbRes = await createGpu({
      async requestAdapter() {
        return rejectSubgroupsAdapter as unknown as GPUAdapter;
      },
    } as unknown as GPU);
    expect(fallbackCalls).toEqual([
      ['timestamp-query', 'shader-f16', 'subgroups'],
      ['timestamp-query', 'shader-f16'],
    ]);
    expect(fbRes.features).toEqual(['shader-f16', 'timestamp-query']);
    expect(deviceSubgroupInfo(fbRes.device)).toBeNull();
    fbRes.vram.detach();
  });

  it('stops feature-stripping retries immediately on DXGI device removal (#5315)', async () => {
    const attempts: GPUFeatureName[][] = [];
    const removedAdapter = {
      features: new Set(['timestamp-query', 'shader-f16', 'subgroups']),
      info: { vendor: 'test', architecture: 'test', device: '', description: '' },
      async requestDevice(desc?: GPUDeviceDescriptor): Promise<GPUDevice> {
        attempts.push([...(desc?.requiredFeatures ?? [])]);
        throw new Error('OperationError: DXGI_ERROR_DEVICE_REMOVED');
      },
    };
    await expect(
      createGpu({
        async requestAdapter() {
          return removedAdapter as unknown as GPUAdapter;
        },
      } as unknown as GPU),
    ).rejects.toThrow(/DXGI_ERROR_DEVICE_REMOVED/);
    expect(attempts).toEqual([['timestamp-query', 'shader-f16', 'subgroups']]);
  });

  it('requests higher maxTextureArrayLayers up to 2048 when adapter supports it and falls back cleanly (#6278)', async () => {
    const requestedDescs: Array<GPUDeviceDescriptor | undefined> = [];
    const adapter = {
      features: new Set<string>(),
      limits: { maxTextureArrayLayers: 4096 },
      info: { vendor: 'test', architecture: 'test', device: 'test', description: 'test' },
      async requestDevice(desc?: GPUDeviceDescriptor): Promise<GPUDevice> {
        requestedDescs.push(desc);
        return {
          features: new Set<string>(),
          limits: {
            maxTextureDimension2D: 8192,
            maxTextureArrayLayers: desc?.requiredLimits?.maxTextureArrayLayers ?? 256,
          },
          lost: new Promise<GPUDeviceLostInfo>(() => {}),
          addEventListener() {},
          removeEventListener() {},
          createTexture: () => ({ destroy() {} }),
          createBuffer: () => ({ destroy() {} }),
          destroy() {},
        } as unknown as GPUDevice;
      },
    };
    const res = await createGpu({
      async requestAdapter() {
        return adapter as unknown as GPUAdapter;
      },
    } as unknown as GPU);
    expect(requestedDescs).toHaveLength(1);
    expect(requestedDescs[0]?.requiredLimits?.maxTextureArrayLayers).toBe(2048);
    expect(res.device.limits.maxTextureArrayLayers).toBe(2048);
    res.vram.detach();

    const rejectLimitsDescs: Array<GPUDeviceDescriptor | undefined> = [];
    const rejectAdapter = {
      features: new Set<string>(),
      limits: { maxTextureArrayLayers: 2048 },
      info: { vendor: 'test', architecture: 'test', device: 'test', description: 'test' },
      async requestDevice(desc?: GPUDeviceDescriptor): Promise<GPUDevice> {
        rejectLimitsDescs.push(desc);
        if (desc?.requiredLimits) throw new Error('OperationError: limit rejected');
        return {
          features: new Set<string>(),
          limits: { maxTextureDimension2D: 8192, maxTextureArrayLayers: 256 },
          lost: new Promise<GPUDeviceLostInfo>(() => {}),
          addEventListener() {},
          removeEventListener() {},
          createTexture: () => ({ destroy() {} }),
          createBuffer: () => ({ destroy() {} }),
          destroy() {},
        } as unknown as GPUDevice;
      },
    };
    const fb = await createGpu({
      async requestAdapter() {
        return rejectAdapter as unknown as GPUAdapter;
      },
    } as unknown as GPU);
    expect(rejectLimitsDescs).toHaveLength(2);
    expect(rejectLimitsDescs[0]?.requiredLimits?.maxTextureArrayLayers).toBe(2048);
    expect(rejectLimitsDescs[1]?.requiredLimits).toBeUndefined();
    expect(fb.device.limits.maxTextureArrayLayers).toBe(256);
    fb.vram.detach();
  });
});

describe('createGpu feature level (#7357)', () => {
  function levelGpu(opts: {
    adapterLimits: Record<string, number>;
    deviceFeatures?: readonly string[];
  }) {
    const adapterCalls: (GPURequestAdapterOptions | undefined)[] = [];
    const deviceCalls: (GPUDeviceDescriptor | undefined)[] = [];
    const adapter = {
      features: new Set<string>(),
      limits: opts.adapterLimits,
      info: { vendor: '', architecture: '', device: '', description: '' },
      async requestDevice(desc?: GPUDeviceDescriptor): Promise<GPUDevice> {
        deviceCalls.push(desc);
        const granted: Record<string, number> = {
          maxStorageBuffersInVertexStage: 0,
          maxStorageTexturesInVertexStage: 0,
          ...(desc?.requiredLimits as Record<string, number> | undefined),
        };
        return {
          features: new Set([...(desc?.requiredFeatures ?? []), ...(opts.deviceFeatures ?? [])]),
          limits: granted,
          lost: new Promise<GPUDeviceLostInfo>(() => {}),
          addEventListener() {},
          removeEventListener() {},
          createTexture: () => ({ destroy() {} }),
          createBuffer: () => ({ destroy() {} }),
          destroy() {},
        } as unknown as GPUDevice;
      },
    };
    const gpu = {
      async requestAdapter(o?: GPURequestAdapterOptions) {
        adapterCalls.push(o);
        return adapter as unknown as GPUAdapter;
      },
    } as unknown as GPU;
    return { gpu, adapterCalls, deviceCalls };
  }
  const roomy = { maxStorageBuffersInVertexStage: 16, maxStorageTexturesInVertexStage: 16 };

  it('core (the default) makes the same request as before', async () => {
    const a = levelGpu({ adapterLimits: roomy, deviceFeatures: ['core-features-and-limits'] });
    const r = await createGpu(a.gpu);
    expect(a.adapterCalls).toEqual([{ powerPreference: 'high-performance' }]);
    expect(a.deviceCalls).toEqual([{ requiredFeatures: [], label: 'arcward' }]);
    expect(r.featureLevel).toBe('core');
    expect(featureLevelOf(r.device)).toBe('core');
    r.vram.detach();

    const b = levelGpu({ adapterLimits: roomy, deviceFeatures: ['core-features-and-limits'] });
    const rb = await createGpu(b.gpu, { featureLevel: 'core', passes: ['trees'] });
    expect(b.adapterCalls).toEqual(a.adapterCalls);
    expect(b.deviceCalls).toEqual(a.deviceCalls);
    rb.vram.detach();
  });

  it('compatibility asks for a compatibility adapter and the vertex storage the passes need', async () => {
    const event = vi.spyOn(obs, 'event');
    const a = levelGpu({ adapterLimits: roomy });
    const r = await createGpu(a.gpu, { featureLevel: 'compatibility' });
    expect(a.adapterCalls).toEqual([
      { powerPreference: 'high-performance', featureLevel: 'compatibility' },
    ]);
    expect(a.deviceCalls[0]?.requiredLimits).toEqual({ maxStorageBuffersInVertexStage: 3 });
    expect(r.featureLevel).toBe('compatibility');
    expect(featureLevelOf(r.device)).toBe('compatibility');
    // (The mock adapter reports only the two vertex-stage limits, so nothing else is raised.)
    expect(r.info.maxStorageBuffersInVertexStage).toBe('3');
    const data = event.mock.calls.find(([name]) => name === 'gpu')?.[1];
    expect(data).toMatchObject({ featureLevel: 'compatibility' });
    r.vram.detach();

    const b = levelGpu({ adapterLimits: roomy });
    const rb = await createGpu(b.gpu, { featureLevel: 'compatibility', passes: ['terrain'] });
    expect(b.deviceCalls[0]?.requiredLimits).toEqual({ maxStorageBuffersInVertexStage: 1 });
    rb.vram.detach();
  });

  it('compatibility never asks for more than the adapter offers', async () => {
    const a = levelGpu({
      adapterLimits: {
        maxStorageBuffersInVertexStage: 1,
        maxStorageTexturesInVertexStage: 0,
        maxTextureArrayLayers: 1024,
        maxComputeWorkgroupSizeX: 256,
      },
    });
    const r = await createGpu(a.gpu, { featureLevel: 'compatibility' });
    expect(a.deviceCalls[0]?.requiredLimits).toEqual({
      maxStorageBuffersInVertexStage: 1,
      maxComputeWorkgroupSizeX: 256,
      maxTextureArrayLayers: 1024,
    });
    r.vram.detach();

    const none = levelGpu({ adapterLimits: {} });
    const rn = await createGpu(none.gpu, { featureLevel: 'compatibility' });
    expect(none.deviceCalls[0]?.requiredLimits).toBeUndefined();
    rn.vram.detach();
  });

  it('a compatibility request that gets core-features-and-limits runs at core', async () => {
    const a = levelGpu({ adapterLimits: roomy, deviceFeatures: ['core-features-and-limits'] });
    const r = await createGpu(a.gpu, { featureLevel: 'compatibility' });
    expect(r.featureLevel).toBe('core');
    r.vram.detach();
  });

  it('featureLevelOf reads a device createGpu never saw from the device itself', () => {
    const fake = (features: string[], limits: object) =>
      ({ features: new Set(features), limits }) as unknown as GPUDevice;
    expect(featureLevelOf(null)).toBe('core');
    expect(
      featureLevelOf(fake(['core-features-and-limits'], { maxStorageBuffersInVertexStage: 8 })),
    ).toBe('core');
    expect(featureLevelOf(fake([], { maxStorageBuffersInVertexStage: 0 }))).toBe('compatibility');
    expect(featureLevelOf(fake([], {}))).toBe('core');
    const marked = fake([], {});
    registerDeviceFeatureLevel(marked, 'compatibility');
    expect(featureLevelOf(marked)).toBe('compatibility');
  });
});
