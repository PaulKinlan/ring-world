import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { NoWebGpuError } from '../device/device.ts';
import type { PassEntry } from './passes.ts';
import { Renderer } from './renderer.ts';

interface FakeGpuState {
  gpu: GPU;
  deviceDestroyed: number;
  unconfigured: number;
  createdBuffers: Array<{ label: string; destroyed: boolean }>;
  querySetDestroyed: number;
  canvas: OffscreenCanvas;
  triggerLost: (reason?: GPUDeviceLostReason, message?: string) => void;
}

function makeFakeGpu(
  opts: {
    timestamps?: boolean;
    maxDim?: number;
    canvasNoContext?: boolean;
    failBufferOnCall?: number;
    failToneMap?: boolean;
    failQuerySet?: boolean;
    failDeviceDestroy?: boolean;
  } = {},
): FakeGpuState {
  let resolveLost: ((info: GPUDeviceLostInfo) => void) | null = null;
  const lost = new Promise<GPUDeviceLostInfo>((res) => {
    resolveLost = res;
  });
  const state: FakeGpuState = {
    gpu: undefined as unknown as GPU,
    deviceDestroyed: 0,
    unconfigured: 0,
    createdBuffers: [],
    querySetDestroyed: 0,
    canvas: undefined as unknown as OffscreenCanvas,
    triggerLost(reason = 'unknown', message = 'simulated loss') {
      resolveLost?.({ reason, message } as GPUDeviceLostInfo);
    },
  };

  let bufferCall = 0;
  const features = new Set<string>(opts.timestamps ? ['timestamp-query'] : []);
  const device = {
    features,
    limits: {
      maxTextureDimension2D: opts.maxDim ?? 4096,
    },
    lost,
    addEventListener() {},
    removeEventListener() {},
    pushErrorScope() {},
    popErrorScope: () => Promise.resolve(null),
    createBuffer(desc: GPUBufferDescriptor) {
      bufferCall++;
      if (opts.failBufferOnCall === bufferCall) {
        throw new Error(`OOM on buffer #${bufferCall} (${desc.label ?? 'unnamed'})`);
      }
      const rec = { label: desc.label ?? 'unnamed', destroyed: false };
      state.createdBuffers.push(rec);
      return {
        destroy() {
          rec.destroyed = true;
        },
      } as unknown as GPUBuffer;
    },
    createBindGroupLayout() {
      return {} as GPUBindGroupLayout;
    },
    createShaderModule() {
      return {} as GPUShaderModule;
    },
    createPipelineLayout() {
      return {} as GPUPipelineLayout;
    },
    createRenderPipeline() {
      if (opts.failToneMap) throw new Error('OOM on tonemap pipeline');
      return {} as GPURenderPipeline;
    },
    createQuerySet() {
      if (opts.failQuerySet) throw new Error('OOM on gpu-timer querySet');
      return {
        destroy() {
          state.querySetDestroyed++;
        },
      } as unknown as GPUQuerySet;
    },
    destroy() {
      state.deviceDestroyed++;
      resolveLost?.({ reason: 'destroyed', message: '' } as GPUDeviceLostInfo);
      if (opts.failDeviceDestroy) throw new Error('secondary destroy failure');
    },
  } as unknown as GPUDevice;

  const adapter = {
    features,
    limits: device.limits,
    info: { vendor: 'test', architecture: 'test', device: 'test', description: 'test' },
    requestDevice: () => Promise.resolve(device),
  } as unknown as GPUAdapter;

  state.gpu = {
    requestAdapter: () => Promise.resolve(adapter),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  } as unknown as GPU;

  const fakeCanvas = {
    width: 300,
    height: 150,
    getContext(kind: string) {
      if (kind !== 'webgpu' || opts.canvasNoContext) return null;
      return {
        configure() {},
        unconfigure() {
          state.unconfigured++;
        },
        getCurrentTexture() {
          return {} as GPUTexture;
        },
      };
    },
  };
  state.canvas = fakeCanvas as unknown as OffscreenCanvas;
  return state;
}

describe('Renderer.resize and #setup() OOM rollback (#926)', () => {
  const prevStage = globalThis.GPUShaderStage;
  const prevBufUsage = globalThis.GPUBufferUsage;
  const prevTexUsage = globalThis.GPUTextureUsage;

  beforeEach(() => {
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { FRAGMENT: 2 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      MAP_READ: 0x0001,
      COPY_SRC: 0x0004,
      COPY_DST: 0x0008,
      UNIFORM: 0x0040,
      QUERY_RESOLVE: 0x0200,
    };
    (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = {
      COPY_SRC: 0x01,
      RENDER_ATTACHMENT: 0x10,
    };
  });

  afterEach(() => {
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevBufUsage;
    (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = prevTexUsage;
  });

  it('ignores non-finite and non-positive resize() inputs while clamping overflow to maxTextureDimension2D', async () => {
    const fake = makeFakeGpu({ maxDim: 2048 });
    const r = new Renderer({
      canvas: fake.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: fake.gpu,
    });
    try {
      // Pre-start valid resize applies once #setup() creates CanvasOutput.
      r.resize(400, 200, 1.5);
      // Invalid pre-start resizes must not overwrite the valid 600x300 target with NaN.
      r.resize(Number.NaN, 100, 1);
      r.resize(100, Number.POSITIVE_INFINITY, 1);
      r.resize(100, 100, Number.NaN);
      r.resize(0, 100, 1);
      r.resize(100, -50, 1);
      r.resize(100, 100, 0);

      await r.start();
      expect(fake.canvas.width).toBe(600);
      expect(fake.canvas.height).toBe(300);

      // Post-start invalid resizes leave the canvas dimensions untouched.
      r.resize(Number.NaN, Number.NaN, 2);
      r.resize(Number.POSITIVE_INFINITY, 200, 1);
      r.resize(-10, 200, 1);
      r.resize(200, 200, -1);
      expect(fake.canvas.width).toBe(600);
      expect(fake.canvas.height).toBe(300);

      // Finite huge dimensions whose product overflows float64 clamp cleanly to maxTextureDimension2D.
      r.resize(1e308, 1e308, 2);
      expect(fake.canvas.width).toBe(2048);
      expect(fake.canvas.height).toBe(2048);
    } finally {
      r.destroy();
    }
  });

  it('destroys GPUDevice when CanvasOutput construction fails in #setup()', async () => {
    const fake = makeFakeGpu({ canvasNoContext: true });
    const r = new Renderer({
      canvas: fake.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: fake.gpu,
    });
    await expect(r.start()).rejects.toBeInstanceOf(NoWebGpuError);
    expect(fake.deviceDestroyed).toBe(1);
    expect(r.device).toBeNull();
    r.destroy();
    expect(fake.deviceDestroyed).toBe(1);
  });

  it('destroys CanvasOutput and GPUDevice when uniform buffer allocation throws in #setup()', async () => {
    const fake = makeFakeGpu({ failBufferOnCall: 1 });
    const r = new Renderer({
      canvas: fake.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: fake.gpu,
    });
    await expect(r.start()).rejects.toThrow('OOM on buffer #1');
    expect(fake.unconfigured).toBe(1);
    expect(fake.deviceDestroyed).toBe(1);
    expect(r.device).toBeNull();
    r.destroy();
  });

  it('destroys uniformBuffer, CanvasOutput, and GPUDevice when ToneMap or GpuTimer throws in #setup()', async () => {
    const fake1 = makeFakeGpu({ failToneMap: true });
    const r1 = new Renderer({
      canvas: fake1.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: fake1.gpu,
    });
    await expect(r1.start()).rejects.toThrow('OOM on tonemap pipeline');
    expect(fake1.createdBuffers).toHaveLength(1);
    expect(fake1.createdBuffers[0]?.destroyed).toBe(true);
    expect(fake1.unconfigured).toBe(1);
    expect(fake1.deviceDestroyed).toBe(1);
    expect(r1.device).toBeNull();

    // OOM on GpuTimer's 2nd buffer (after uniformBuffer + querySet + resolve buffer) cleans up everything.
    const fake2 = makeFakeGpu({ timestamps: true, failBufferOnCall: 3 });
    const r2 = new Renderer({
      canvas: fake2.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: fake2.gpu,
    });
    await expect(r2.start()).rejects.toThrow('OOM on buffer #3');
    expect(fake2.createdBuffers).toHaveLength(2);
    expect(fake2.createdBuffers.every((b) => b.destroyed)).toBe(true);
    expect(fake2.querySetDestroyed).toBe(1);
    expect(fake2.unconfigured).toBe(1);
    expect(fake2.deviceDestroyed).toBe(1);
    expect(r2.device).toBeNull();
  });

  it('rolls back timer, buffers, output, and device without spurious recovery when onDevice throws (and isolates cleanup throws)', async () => {
    const fake = makeFakeGpu({ timestamps: true, failDeviceDestroy: true });
    let fatalCount = 0;
    const r = new Renderer({
      canvas: fake.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: fake.gpu,
      onDevice() {
        throw new Error('simulated onDevice failure');
      },
      onFatal() {
        fatalCount++;
      },
    });

    await expect(r.start()).rejects.toThrow('simulated onDevice failure');
    fake.triggerLost('unknown', 'lost after onDevice failure');
    await Promise.resolve();
    expect(fake.createdBuffers.every((b) => b.destroyed)).toBe(true);
    expect(fake.querySetDestroyed).toBe(1);
    expect(fake.unconfigured).toBe(1);
    expect(fake.deviceDestroyed).toBe(1);
    expect(r.device).toBeNull();
    expect(r.stats.recoveries).toBe(0);
    expect(fatalCount).toBe(0);
  });

  it('rejects start() cleanly without double-destroying GPUDevice if destroy() runs while #initPasses awaits', async () => {
    const fake = makeFakeGpu({ timestamps: true });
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
      canvas: fake.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [asyncPass],
      gpu: fake.gpu,
    });
    r.setRing(debugRing());

    const startPromise = r.start();
    for (let i = 0; i < 6 && !releaseInit; i++) {
      await Promise.resolve();
    }
    expect(releaseInit).toBeDefined();

    r.destroy();
    releaseInit();

    await expect(startPromise).rejects.toThrow('renderer destroyed during start');
    expect(passDestroyed).toBeGreaterThanOrEqual(1);
    expect(fake.createdBuffers.every((b) => b.destroyed)).toBe(true);
    expect(fake.querySetDestroyed).toBe(1);
    expect(fake.unconfigured).toBe(1);
    expect(fake.deviceDestroyed).toBe(1);
    expect(r.device).toBeNull();
  });
});
