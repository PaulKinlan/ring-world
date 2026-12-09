// Node unit tests for Renderer.resize() bounds/NaN guards and Renderer.#setup() partial GPU
// cleanup on OOM / mid-setup errors (#926).
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { PassEntry } from './passes.ts';
import { Renderer } from './renderer.ts';

const g = globalThis as unknown as {
  GPUBufferUsage?: Record<string, number>;
  GPUMapMode?: Record<string, number>;
  GPUShaderStage?: Record<string, number>;
  GPUTextureUsage?: Record<string, number>;
};
g.GPUBufferUsage ??= {
  MAP_READ: 0x0001,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  UNIFORM: 0x0040,
  QUERY_RESOLVE: 0x0200,
};
g.GPUMapMode ??= { READ: 0x0001 };
g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
g.GPUTextureUsage ??= {
  COPY_SRC: 0x01,
  COPY_DST: 0x02,
  TEXTURE_BINDING: 0x04,
  RENDER_ATTACHMENT: 0x10,
};

interface FakeSetupOptions {
  failConfigure?: boolean;
  failBufferLabel?: string;
  failRenderPipeline?: boolean;
  failQuerySet?: boolean;
  failDeviceDestroy?: boolean;
  maxTextureDimension2D?: number;
}

function makeFakeGpuEnv(opts: FakeSetupOptions = {}) {
  const createdBuffers: Array<{ label: string; destroyed: boolean }> = [];
  const createdQuerySets: Array<{ destroyed: boolean }> = [];
  let deviceDestroyed = 0;
  let canvasUnconfigured = 0;
  let resolveLost: ((info: GPUDeviceLostInfo) => void) | null = null;

  const lost = new Promise<GPUDeviceLostInfo>((res) => {
    resolveLost = res;
  });

  const device = {
    features: new Set<string>(['timestamp-query']),
    limits: {
      maxTextureDimension2D: opts.maxTextureDimension2D ?? 8192,
      maxTextureArrayLayers: 256,
      maxBindGroups: 4,
      maxUniformBufferBindingSize: 65536,
      maxStorageBufferBindingSize: 134217728,
      maxBufferSize: 268435456,
      maxComputeWorkgroupStorageSize: 16384,
      maxComputeInvocationsPerWorkgroup: 256,
    },
    lost,
    queue: {
      submit() {},
      writeBuffer() {},
    },
    addEventListener() {},
    pushErrorScope() {},
    async popErrorScope() {
      return null;
    },
    createBindGroupLayout() {
      return {};
    },
    createPipelineLayout() {
      return {};
    },
    createShaderModule() {
      return {};
    },
    createRenderPipeline() {
      if (opts.failRenderPipeline) throw new Error('simulated pipeline OOM');
      return {};
    },
    createBuffer(desc: GPUBufferDescriptor) {
      if (opts.failBufferLabel && desc.label === opts.failBufferLabel) {
        throw new Error(`simulated buffer OOM: ${desc.label}`);
      }
      const entry = { label: desc.label ?? '', destroyed: false };
      createdBuffers.push(entry);
      return {
        label: desc.label,
        size: desc.size,
        usage: desc.usage,
        destroy() {
          entry.destroyed = true;
        },
      };
    },
    createQuerySet(desc: GPUQuerySetDescriptor) {
      if (opts.failQuerySet) throw new Error('simulated querySet OOM');
      const entry = { destroyed: false };
      createdQuerySets.push(entry);
      return {
        type: desc.type,
        count: desc.count,
        destroy() {
          entry.destroyed = true;
        },
      };
    },
    destroy() {
      deviceDestroyed++;
      resolveLost?.({ reason: 'destroyed', message: '' } as GPUDeviceLostInfo);
      if (opts.failDeviceDestroy) throw new Error('simulated secondary destroy error');
    },
  } as unknown as GPUDevice;

  const adapter = {
    features: new Set<string>(['timestamp-query']),
    info: { vendor: 'fake', architecture: 'fake', device: 'fake', description: 'fake' },
    async requestDevice() {
      return device;
    },
  } as unknown as GPUAdapter;

  const gpu = {
    async requestAdapter() {
      return adapter;
    },
    getPreferredCanvasFormat() {
      return 'bgra8unorm' as GPUTextureFormat;
    },
  } as unknown as GPU;

  const canvas = {
    width: 100,
    height: 100,
    getContext() {
      return {
        configure() {
          if (opts.failConfigure) throw new Error('simulated configure failure');
        },
        getCurrentTexture() {
          return { width: canvas.width, height: canvas.height, createView: () => ({}) };
        },
        unconfigure() {
          canvasUnconfigured++;
        },
      };
    },
  } as unknown as OffscreenCanvas;

  return {
    gpu,
    canvas,
    createdBuffers,
    createdQuerySets,
    get deviceDestroyed() {
      return deviceDestroyed;
    },
    get canvasUnconfigured() {
      return canvasUnconfigured;
    },
    triggerLost(reason: GPUDeviceLostReason = 'unknown', message = 'lost after failure') {
      resolveLost?.({ reason, message } as GPUDeviceLostInfo);
    },
  };
}

const activeRenderers: Renderer[] = [];
afterEach(() => {
  for (const r of activeRenderers.splice(0)) r.destroy();
});

describe('Renderer.resize() and #setup() cleanup (#926)', () => {
  it('sanitizes constructor opts.size and ignores non-finite/non-positive resize inputs without mutating valid bounds', async () => {
    const texEnv = makeFakeGpuEnv();
    const rTex = new Renderer({
      size: { width: Number.NaN, height: -5 },
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: texEnv.gpu,
    });
    activeRenderers.push(rTex);
    await rTex.start();
    expect(rTex.sceneTargets).toBeDefined();

    const rClamped = new Renderer({
      size: { width: 20_000, height: 10_000 },
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: texEnv.gpu,
    });
    activeRenderers.push(rClamped);
    await rClamped.start();
    // TextureOutput receives clamped 8192x8192 rather than oversized or NaN bounds.
    rClamped.resize(1e308, 100, 2);
    rClamped.resize(Number.NaN, 100, 2);

    const env = makeFakeGpuEnv({ maxTextureDimension2D: Number.NaN });
    const r = new Renderer({
      canvas: env.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: env.gpu,
    });
    activeRenderers.push(r);
    await r.start();

    r.resize(320.4, 180.6, 2);
    expect(env.canvas.width).toBe(641);
    expect(env.canvas.height).toBe(361);

    // Non-finite or non-positive width/height/dpr must be ignored without mutating existing size.
    r.resize(Number.NaN, Number.POSITIVE_INFINITY, 1);
    expect(env.canvas.width).toBe(641);
    expect(env.canvas.height).toBe(361);

    r.resize(400, 200, Number.NaN);
    expect(env.canvas.width).toBe(641);
    expect(env.canvas.height).toBe(361);

    r.resize(0, -10, 1);
    expect(env.canvas.width).toBe(641);
    expect(env.canvas.height).toBe(361);

    r.resize(400, 200, -2);
    expect(env.canvas.width).toBe(641);
    expect(env.canvas.height).toBe(361);

    // Fallback maxTextureDimension2D = 8192 caps extreme positive extents even if limit is NaN.
    r.resize(20_000, 12_000, 1);
    expect(env.canvas.width).toBe(8192);
    expect(env.canvas.height).toBe(8192);
  });

  it('destroys gpu.device if CanvasOutput configuration fails in #setup()', async () => {
    const env = makeFakeGpuEnv({ failConfigure: true });
    const r = new Renderer({
      canvas: env.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: env.gpu,
    });
    activeRenderers.push(r);

    await expect(r.start()).rejects.toThrow('simulated configure failure');
    expect(env.deviceDestroyed).toBe(1);
    expect(r.device).toBeNull();
  });

  it('unconfigures canvas, destroys gpu.device, and preserves original setup error if secondary cleanup throws', async () => {
    const env = makeFakeGpuEnv({ failBufferLabel: 'frame uniforms', failDeviceDestroy: true });
    const r = new Renderer({
      canvas: env.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: env.gpu,
    });
    activeRenderers.push(r);

    await expect(r.start()).rejects.toThrow('simulated buffer OOM: frame uniforms');
    expect(env.canvasUnconfigured).toBe(1);
    expect(env.deviceDestroyed).toBe(1);
    expect(r.device).toBeNull();
  });

  it('destroys frame uniforms buffer, output, and gpu.device if ToneMap pipeline creation fails', async () => {
    const env = makeFakeGpuEnv({ failRenderPipeline: true });
    const r = new Renderer({
      canvas: env.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: env.gpu,
    });
    activeRenderers.push(r);

    await expect(r.start()).rejects.toThrow('simulated pipeline OOM');
    expect(env.createdBuffers.some((b) => b.label === 'frame uniforms' && b.destroyed)).toBe(true);
    expect(env.canvasUnconfigured).toBe(1);
    expect(env.deviceDestroyed).toBe(1);
    expect(r.device).toBeNull();
  });

  it('cleans up timer, uniforms, output, and gpu.device without triggering spurious recovery if GpuTimer or onDevice throws', async () => {
    const env = makeFakeGpuEnv({ failQuerySet: true });
    let fatalCount = 0;
    const r = new Renderer({
      canvas: env.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: env.gpu,
      onFatal() {
        fatalCount++;
      },
    });
    activeRenderers.push(r);

    await expect(r.start()).rejects.toThrow('simulated querySet OOM');
    env.triggerLost('unknown', 'after failed setup');
    await Promise.resolve();
    expect(env.createdBuffers.every((b) => b.destroyed)).toBe(true);
    expect(env.canvasUnconfigured).toBe(1);
    expect(env.deviceDestroyed).toBe(1);
    expect(r.stats.recoveries).toBe(0);
    expect(fatalCount).toBe(0);

    const env2 = makeFakeGpuEnv();
    const r2 = new Renderer({
      canvas: env2.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: env2.gpu,
      onDevice() {
        throw new Error('simulated onDevice failure');
      },
    });
    activeRenderers.push(r2);

    await expect(r2.start()).rejects.toThrow('simulated onDevice failure');
    expect(env2.createdBuffers.every((b) => b.destroyed)).toBe(true);
    expect(env2.createdQuerySets.every((q) => q.destroyed)).toBe(true);
    expect(env2.canvasUnconfigured).toBe(1);
    expect(env2.deviceDestroyed).toBe(1);
    expect(r2.device).toBeNull();
  });

  it('tears down cleanly and rejects start() if destroy() is called while #initPasses awaits', async () => {
    const env = makeFakeGpuEnv();
    let releaseInit!: () => void;
    let passDestroyed = 0;
    const asyncPass: PassEntry = {
      id: 'slow',
      module: {
        default: () => ({
          name: 'slow',
          order: 100,
          init: () =>
            new Promise<void>((res) => {
              releaseInit = res;
            }),
          setRing() {},
          encode() {},
          destroy() {
            passDestroyed++;
          },
        }),
      },
    };

    const r = new Renderer({
      canvas: env.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [asyncPass],
      gpu: env.gpu,
    });
    activeRenderers.push(r);
    r.setRing(debugRing());

    const startPromise = r.start();
    // Wait a microtask tick for #initPasses to start awaiting pass.init().
    for (let i = 0; i < 6 && !releaseInit; i++) {
      await Promise.resolve();
    }
    expect(releaseInit).toBeDefined();

    r.destroy();
    releaseInit();

    await expect(startPromise).rejects.toThrow('renderer destroyed during start');
    expect(passDestroyed).toBeGreaterThanOrEqual(1);
    expect(env.createdBuffers.every((b) => b.destroyed)).toBe(true);
    expect(env.canvasUnconfigured).toBe(1);
    expect(env.deviceDestroyed).toBeGreaterThanOrEqual(1);
  });
});
