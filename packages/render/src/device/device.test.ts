// Unit tests for WebGPU adapter feature negotiation in createGpu (#1088).
import { stopObs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu, NoWebGpuError } from './device.ts';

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
  stopObs();
});

describe('createGpu feature negotiation', () => {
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

  it('throws NoWebGpuError when navigator.gpu lacks requestAdapter or features is non-iterable', async () => {
    await expect(createGpu({} as unknown as GPU)).rejects.toBeInstanceOf(NoWebGpuError);
    await expect(
      createGpu({
        async requestAdapter() {
          return {} as unknown as GPUAdapter;
        },
      } as unknown as GPU),
    ).rejects.toBeInstanceOf(NoWebGpuError);

    const res = await createGpu({
      async requestAdapter() {
        return {
          features: undefined,
          async requestDevice() {
            return {
              features: {},
              limits: { maxTextureDimension2D: 2048 },
              lost: new Promise<GPUDeviceLostInfo>(() => {}),
              addEventListener() {},
              removeEventListener() {},
              createTexture: () => ({ destroy() {} }),
              createBuffer: () => ({ destroy() {} }),
              destroy() {},
            } as unknown as GPUDevice;
          },
        } as unknown as GPUAdapter;
      },
    } as unknown as GPU);
    expect(res.features).toEqual([]);
    expect(res.timestamps).toBe(false);
    res.vram.detach();
  });
});
