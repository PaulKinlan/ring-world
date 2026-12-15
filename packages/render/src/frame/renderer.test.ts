import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { flushObs, initObs, obs, stopObs } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { NoWebGpuError } from '../device/device.ts';
import { HullPass } from '../hull/pass.ts';
import { HullFrameGate } from '../hull/policy.ts';
import { PrepassPass } from '../prepass/pass.ts';
import { COALESCED_GPU_PASSES_EVENT } from './coalesce-telemetry.ts';
import { type FrameHookPass, resolveInternalSize } from './hifi-hooks.ts';
import { CLOSED_CYLINDER_AUTO_FLAGS, type PassEntry } from './pass-filter.ts';
import { PASS_INIT_CONCURRENCY, Renderer } from './renderer.ts';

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
    stopObs();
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
    stopObs();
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

describe('Renderer lifecycle, captureOneShot, GpuTimer abort, and resolveInternalSize guards (#1768)', () => {
  const prevStage = globalThis.GPUShaderStage;
  const prevBufUsage = globalThis.GPUBufferUsage;
  const prevTexUsage = globalThis.GPUTextureUsage;
  const prevMapMode = globalThis.GPUMapMode;

  beforeEach(() => {
    stopObs();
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
      TEXTURE_BINDING: 0x04,
      RENDER_ATTACHMENT: 0x10,
    };
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = { READ: 1 };
  });

  afterEach(() => {
    stopObs();
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevBufUsage;
    (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = prevTexUsage;
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMapMode;
  });

  function makeFrameCapableFakeGpu(
    opts: {
      timestamps?: boolean;
      failQuerySetDestroy?: boolean;
      failUniformDestroy?: boolean;
      failUnconfigure?: boolean;
      failDeviceDestroy?: boolean;
      failUnmapOnce?: boolean;
      failSubmitOnce?: boolean;
      /** GPU duration (ns) reported by timestamp readback for each timed pass, keyed by its label. */
      timestampDurationNs?: (label: string) => number;
    } = {},
  ) {
    let failUnmapRemaining = opts.failUnmapOnce ? 1 : 0;
    let failSubmitRemaining = opts.failSubmitOnce ? 1 : 0;
    // Timed-frame slot -> pass label, captured from `timestampWrites` on begin*Pass.
    const slotLabels: string[] = [];
    const recordTimestampSlot = (
      desc: GPURenderPassDescriptor | GPUComputePassDescriptor | undefined,
    ) => {
      const tw = desc?.timestampWrites;
      const begin = tw?.beginningOfPassWriteIndex;
      if (typeof begin === 'number') slotLabels[begin >> 1] = desc?.label ?? '';
    };
    const stats = {
      querySetDestroyed: 0,
      uniformDestroyed: 0,
      stagingDestroyed: 0,
      texturesDestroyed: 0,
      unconfigured: 0,
      deviceDestroyed: 0,
      mapAsyncCalls: 0,
      resolveQuerySetCalls: 0,
      lastUniformF32: null as Float32Array | null,
    };
    const features = new Set<string>(opts.timestamps ? ['timestamp-query'] : []);
    const device = {
      features,
      limits: { maxTextureDimension2D: 4096 },
      lost: new Promise<GPUDeviceLostInfo>(() => {}),
      queue: {
        writeBuffer(
          _buffer: GPUBuffer,
          _offset: number,
          data: BufferSource,
          byteOffset = 0,
          size?: number,
        ) {
          if (data instanceof ArrayBuffer) {
            const len = size ?? data.byteLength - byteOffset;
            stats.lastUniformF32 = new Float32Array(data.slice(byteOffset, byteOffset + len));
          }
        },
        submit() {
          if (failSubmitRemaining > 0) {
            failSubmitRemaining--;
            throw new Error('simulated submit failure');
          }
        },
      },
      addEventListener() {},
      removeEventListener() {},
      pushErrorScope() {},
      popErrorScope: () => Promise.resolve(null),
      createBuffer(desc: GPUBufferDescriptor) {
        const label = desc.label ?? '';
        const backing = new ArrayBuffer(Math.max(256, desc.size));
        return {
          label,
          size: desc.size,
          mapAsync() {
            stats.mapAsyncCalls++;
            return Promise.resolve();
          },
          getMappedRange(offset = 0, size?: number) {
            if (opts.timestampDurationNs && label.startsWith('gpu-timer readback')) {
              // 4 u32 words per timed pass: begin lo/hi, end lo/hi (ns).
              const words = new Uint32Array((size ?? backing.byteLength) / 4);
              for (let k = 0; k * 4 + 3 < words.length; k++) {
                const dur = opts.timestampDurationNs(slotLabels[k] ?? '');
                words[k * 4] = 1000;
                words[k * 4 + 2] = 1000 + dur;
              }
              return words.buffer.slice(offset, offset + words.byteLength);
            }
            return backing;
          },
          unmap() {
            if (label === 'postcard-readback' && failUnmapRemaining > 0) {
              failUnmapRemaining--;
              throw new Error('device lost during unmap');
            }
          },
          destroy() {
            if (label === 'frame uniforms') {
              stats.uniformDestroyed++;
              if (opts.failUniformDestroy) throw new Error('uniform destroy failed');
            } else if (label === 'postcard-readback') {
              stats.stagingDestroyed++;
            }
          },
        } as unknown as GPUBuffer;
      },
      createTexture(desc: GPUTextureDescriptor) {
        const sz = desc.size as GPUExtent3DDict;
        return {
          width: sz.width,
          height: sz.height ?? 1,
          createView() {
            return {} as GPUTextureView;
          },
          destroy() {
            stats.texturesDestroyed++;
          },
        } as unknown as GPUTexture;
      },
      createCommandEncoder() {
        return {
          beginRenderPass(desc?: GPURenderPassDescriptor) {
            recordTimestampSlot(desc);
            return {
              setPipeline() {},
              setBindGroup() {},
              setViewport() {},
              setScissorRect() {},
              draw() {},
              end() {},
            } as unknown as GPURenderPassEncoder;
          },
          beginComputePass(desc?: GPUComputePassDescriptor) {
            recordTimestampSlot(desc);
            return { end() {} } as unknown as GPUComputePassEncoder;
          },
          copyTextureToBuffer() {},
          resolveQuerySet() {
            stats.resolveQuerySetCalls++;
          },
          copyBufferToBuffer() {},
          finish() {
            return {} as GPUCommandBuffer;
          },
        } as unknown as GPUCommandEncoder;
      },
      createBindGroupLayout() {
        return {} as GPUBindGroupLayout;
      },
      createBindGroup() {
        return {} as GPUBindGroup;
      },
      createShaderModule() {
        return {} as GPUShaderModule;
      },
      createPipelineLayout() {
        return {} as GPUPipelineLayout;
      },
      createRenderPipeline() {
        return {} as GPURenderPipeline;
      },
      createQuerySet() {
        return {
          destroy() {
            stats.querySetDestroyed++;
            if (opts.failQuerySetDestroy) throw new Error('querySet destroy failed');
          },
        } as unknown as GPUQuerySet;
      },
      destroy() {
        stats.deviceDestroyed++;
        if (opts.failDeviceDestroy) throw new Error('device destroy failed');
      },
    } as unknown as GPUDevice;

    const adapter = {
      features,
      limits: device.limits,
      info: { vendor: 'test', architecture: 'test', device: 'test', description: 'test' },
      requestDevice: () => Promise.resolve(device),
    } as unknown as GPUAdapter;

    const gpu = {
      requestAdapter: () => Promise.resolve(adapter),
      getPreferredCanvasFormat: () => 'bgra8unorm',
    } as unknown as GPU;

    const canvas = {
      width: 64,
      height: 32,
      getContext() {
        return {
          configure() {},
          unconfigure() {
            stats.unconfigured++;
            if (opts.failUnconfigure) throw new Error('unconfigure failed');
          },
          getCurrentTexture() {
            return {
              width: 64,
              height: 32,
              createView() {
                return {} as GPUTextureView;
              },
            } as unknown as GPUTexture;
          },
        };
      },
    } as unknown as OffscreenCanvas;

    return { gpu, canvas, stats };
  }

  it('resolveInternalSize guards non-finite or non-positive maxDim and output extents', () => {
    const out = new Int32Array(2);
    resolveInternalSize(1280, 720, 'hero', null, 16, Number.NaN, out);
    expect(out[0]).toBe(1280);
    expect(out[1]).toBe(720);

    resolveInternalSize(1280, 720, 'hero', { internalScale: () => 0.75 }, 16, 0, out);
    expect(out[0]).toBeGreaterThanOrEqual(1);
    expect(out[1]).toBeGreaterThanOrEqual(1);

    resolveInternalSize(Number.NaN, -50, 'laptop', { internalScale: () => 0.8 }, 16, -10, out);
    expect(out[0]).toBe(1);
    expect(out[1]).toBe(1);
  });

  it('destroy() isolates throwing resource cleanups and still tears down uniform buffer, output, and device', async () => {
    const fake = makeFrameCapableFakeGpu({
      timestamps: true,
      failQuerySetDestroy: true,
      failUniformDestroy: true,
      failUnconfigure: true,
      failDeviceDestroy: true,
    });
    const r = new Renderer({
      canvas: fake.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: fake.gpu,
    });
    await r.start();
    expect(() => r.destroy()).not.toThrow();
    expect(fake.stats.querySetDestroyed).toBe(1);
    expect(fake.stats.uniformDestroyed).toBe(1);
    expect(fake.stats.unconfigured).toBe(1);
    expect(fake.stats.deviceDestroyed).toBe(1);
    expect(r.device).toBeNull();
  });

  it('captureOneShot() still destroys staging buffer/tempOut and clears #capturing when unmap() throws', async () => {
    const fake = makeFrameCapableFakeGpu({ failUnmapOnce: true });
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: fake.gpu,
    });
    try {
      await r.start();
      const first = await r.captureOneShot({ scale: 1 });
      expect(first.width).toBe(32);
      expect(first.height).toBe(16);
      expect(fake.stats.stagingDestroyed).toBe(1);
      // Must NOT stay wedged with 'frame capture already in progress'.
      const second = await r.captureOneShot({ scale: 1 });
      expect(second.width).toBe(32);
      expect(fake.stats.stagingDestroyed).toBe(2);
    } finally {
      r.destroy();
    }
  });

  it('frame() aborts GpuTimer on post-begin hook throw and queue.submit() throw, and guards non-finite jitter/nowMs', async () => {
    const fake = makeFrameCapableFakeGpu({ timestamps: true, failSubmitOnce: true });
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'high',
      passes: [],
      gpu: fake.gpu,
    });
    try {
      await r.start();
      r.setRing(debugRing());
      r.setFrameHooks({
        jitter(_idx, _w, _h, _q, out2) {
          out2[0] = Number.NaN;
          out2[1] = Number.POSITIVE_INFINITY;
        },
      });
      // Frame 1: queue.submit() throws after timer setup; must not wedge #encoding or leak timer slot.
      expect(() => r.frame(Number.NaN)).toThrow('simulated submit failure');

      // Throw inside a post-tonemap hook on timed frame #4 -> timer.abort() must free the readback slot.
      let shouldThrowHook = false;
      const removeHook = r.addPostToneMapHook(() => {
        if (shouldThrowHook) throw new Error('hook boom');
      });
      r.frame(16);
      r.frame(32);
      shouldThrowHook = true;
      expect(() => r.frame(48)).toThrow('hook boom');
      shouldThrowHook = false;
      removeHook();

      // Next 4 frames (including timed frame #8) execute cleanly with finite uniforms.
      for (let i = 0; i < 4; i++) {
        r.frame(64 + i * 16);
      }
      expect(fake.stats.resolveQuerySetCalls).toBeGreaterThanOrEqual(1);
      expect(fake.stats.mapAsyncCalls).toBeGreaterThanOrEqual(1);
      expect(fake.stats.lastUniformF32).not.toBeNull();
      const uploaded = fake.stats.lastUniformF32 as Float32Array;
      for (let i = 0; i < uploaded.length; i++) {
        expect(Number.isFinite(uploaded[i])).toBe(true);
      }
    } finally {
      r.destroy();
    }
  });

  it('preserves coalesced batching and exposes host -> joined pass membership via stats & render.gpu_coalesced (#5746)', async () => {
    const records: Array<{ k: string; n?: string; d?: Record<string, unknown> }> = [];
    initObs({
      thread: 'render',
      dev: false,
      port: {
        postMessage(msg: {
          records?: Array<{ k: string; n?: string; d?: Record<string, unknown> }>;
        }) {
          for (const rec of msg?.records ?? []) records.push(rec);
        },
      } as unknown as MessagePort,
    });
    const fake = makeFrameCapableFakeGpu({
      timestamps: true,
      timestampDurationNs: (label) => (label === 'fauna' ? 1_450_000 : 0),
    });
    let skyDraws = 0;
    let skyCoalesced = true;
    const faunaPass: RenderPass = {
      name: 'fauna',
      order: PASS_ORDER.groundcover + 10, // 250 (writable depth host)
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'fauna',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: {
            view: ctx.depthView,
            depthLoadOp: 'load',
            depthStoreOp: 'store',
          },
        });
        rp.draw(12, 1);
        rp.end();
      },
      destroy() {},
    };
    const skyPass: FrameHookPass = {
      name: 'sky',
      order: PASS_ORDER.groundcover + 20, // 260 (SKY_PASS_ORDER coalesced into open host)
      async init() {},
      setRing() {},
      encode(ctx) {
        if (!skyCoalesced) return;
        const shared = (
          ctx as { sharedColorPass?: { encoder: GPURenderPassEncoder; hasDepth: boolean } }
        ).sharedColorPass;
        if (shared?.hasDepth) {
          skyDraws++;
          shared.encoder.draw(3);
        }
      },
      destroy() {},
    };
    const sceneCopyPass: RenderPass = {
      name: 'scene-copy',
      order: PASS_ORDER.sceneCopy,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };
    const passes: PassEntry[] = [
      { id: 'fauna', module: { default: () => faunaPass } },
      { id: 'sky', module: { default: () => skyPass } },
      { id: 'scene-copy', module: { default: () => sceneCopyPass } },
    ];
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'high',
      passes,
      gpu: fake.gpu,
    });
    try {
      await r.start();
      r.setRing(debugRing());
      for (let i = 0; i < 20; i++) await Promise.resolve();
      for (let i = 0; i < 8; i++) r.frame(16 * (i + 1));
      for (let i = 0; i < 20; i++) await Promise.resolve();
      flushObs();

      // Batching preserved: sky drew every frame into fauna's open pass; gpu.sky is absent.
      expect(skyDraws).toBe(8);
      expect(obs.hist('gpu.fauna').summary().count).toBeGreaterThanOrEqual(1);
      expect(obs.hist('gpu.sky').summary().count).toBe(0);
      expect(r.stats.coalescedGpuPasses).toEqual({ fauna: ['sky'] });

      const coalescedEvents = records.filter(
        (rec) => rec.k === 'event' && rec.n === COALESCED_GPU_PASSES_EVENT,
      );
      expect(coalescedEvents).toHaveLength(1);
      expect(coalescedEvents[0]?.d).toEqual({ groups: { fauna: ['sky'] } });

      // Once coalescing stops, stats & event clear cleanly without stale membership.
      skyCoalesced = false;
      r.frame(16 * 9);
      flushObs();
      expect(r.stats.coalescedGpuPasses).toEqual({});
      const clearedEvents = records.filter(
        (rec) => rec.k === 'event' && rec.n === COALESCED_GPU_PASSES_EVENT,
      );
      expect(clearedEvents).toHaveLength(2);
      expect(clearedEvents[1]?.d).toEqual({ groups: {} });
    } finally {
      r.destroy();
      stopObs();
    }
  });

  it('charges preparePrepass compute to the owning pass segment, not gpu.prepass (#4730)', async () => {
    // Every timed pass reports a known GPU duration by label: owner compute = 5 ms,
    // the prepass opaque render pass = 1 ms, everything else = 0.
    const fake = makeFrameCapableFakeGpu({
      timestamps: true,
      timestampDurationNs: (label) =>
        label === 'attr-owner.scatter' ? 5_000_000 : label === 'prepass.opaque' ? 1_000_000 : 0,
    });
    const calls: string[] = [];
    const ownerPass: FrameHookPass = {
      name: 'attr-owner',
      order: PASS_ORDER.groundcover,
      async init() {},
      setRing() {},
      preparePrepass(ctx) {
        calls.push('preparePrepass');
        ctx.encoder.beginComputePass({ label: 'attr-owner.scatter' }).end();
      },
      prepass() {
        calls.push('prepass');
      },
      encode() {},
      destroy() {},
    };
    const passes: PassEntry[] = [
      { id: 'prepass', module: { default: () => new PrepassPass() } },
      { id: 'attr-owner', module: { default: () => ownerPass } },
    ];
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'high',
      passes,
      gpu: fake.gpu,
    });
    try {
      await r.start();
      r.setRing(debugRing());
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(r.stats.passes).toEqual(['prepass', 'attr-owner']);
      // GpuTimer times 1 frame in 4; run 8 frames so at least one timed frame is read back.
      for (let i = 0; i < 8; i++) r.frame(16 * (i + 1));
      for (let i = 0; i < 20; i++) await Promise.resolve();

      // Hook ran exactly once per frame (Renderer hoist), never a second time inside PrepassPass.
      expect(calls.filter((c) => c === 'preparePrepass')).toHaveLength(8);
      expect(calls.filter((c) => c === 'prepass')).toHaveLength(8);

      const owner = obs.hist('gpu.attr-owner').summary();
      const prepass = obs.hist('gpu.prepass').summary();
      expect(owner.count).toBeGreaterThanOrEqual(1);
      expect(prepass.count).toBeGreaterThanOrEqual(1);
      // 5 ms compute lands on the owner; gpu.prepass is the 1 ms raster pass only (not 6 ms).
      expect(owner.max).toBeGreaterThan(4.5);
      expect(owner.max).toBeLessThan(5.5);
      expect(prepass.max).toBeGreaterThan(0.9);
      expect(prepass.max).toBeLessThan(1.5);
    } finally {
      r.destroy();
    }
  });

  it('emits render.size obs events only when output size, internal size, or quality changes (#4575)', async () => {
    const events: Array<{ n: string; d?: Record<string, unknown> }> = [];
    stopObs();
    initObs({
      thread: 'render',
      dev: true,
      port: {
        postMessage(batch: {
          records?: Array<{ k: string; n: string; d?: Record<string, unknown> }>;
        }) {
          for (const rec of batch?.records ?? []) {
            if (rec.k === 'event' && rec.n === 'render.size') {
              events.push({ n: rec.n, d: rec.d });
            }
          }
        },
      } as unknown as MessagePort,
    });
    const fake = makeFrameCapableFakeGpu();
    let scale = 1;
    const r = new Renderer({
      canvas: fake.canvas,
      flags: new Set(),
      quality: 'high',
      passes: [],
      gpu: fake.gpu,
    });
    try {
      await r.start();
      r.setRing(debugRing());
      r.setFrameHooks({ internalScale: () => scale });

      r.frame(16);
      r.frame(32);
      flushObs();
      expect(events).toHaveLength(1);
      expect(events[0]?.d).toEqual({
        ow: 64,
        oh: 32,
        iw: 64,
        ih: 32,
        quality: 'hero',
        cap: true,
      });

      scale = 0.75;
      r.frame(48);
      flushObs();
      expect(events).toHaveLength(2);
      expect(events[1]?.d).toEqual({
        ow: 64,
        oh: 32,
        iw: 48,
        ih: 24,
        quality: 'hero',
        cap: true,
      });
    } finally {
      r.destroy();
      stopObs();
    }
  });

  it('clears prior unflushed obs records via stopObs before isolating render.size telemetry (#4649)', async () => {
    initObs({
      thread: 'render',
      dev: false,
      port: { postMessage() {} } as unknown as MessagePort,
    });
    const staleGpu = makeFrameCapableFakeGpu();
    const stale = new Renderer({
      canvas: staleGpu.canvas,
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: staleGpu.gpu,
    });
    const events: Array<{ n: string; d?: Record<string, unknown> }> = [];
    const cleanGpu = makeFrameCapableFakeGpu();
    const clean = new Renderer({
      canvas: cleanGpu.canvas,
      flags: new Set(),
      quality: 'high',
      passes: [],
      gpu: cleanGpu.gpu,
    });
    try {
      await stale.start();
      stale.setRing(debugRing());
      stale.frame(16);

      stopObs();
      initObs({
        thread: 'render',
        dev: true,
        port: {
          postMessage(batch: {
            records?: Array<{ k: string; n: string; d?: Record<string, unknown> }>;
          }) {
            for (const rec of batch?.records ?? []) {
              if (rec.k === 'event' && rec.n === 'render.size') {
                events.push({ n: rec.n, d: rec.d });
              }
            }
          },
        } as unknown as MessagePort,
      });

      await clean.start();
      clean.setRing(debugRing());
      clean.frame(16);
      flushObs();
      expect(events).toHaveLength(1);
      expect(events[0]?.d?.quality).toBe('hero');
    } finally {
      stale.destroy();
      clean.destroy();
      stopObs();
    }
  });

  it('auto-activates closed-cylinder passes at boot and reconciles cleanly across open <-> caps setRing transitions (#2219)', async () => {
    const events: string[] = [];
    const makeMockEntry = (
      id: string,
      order: number,
      flag?: string,
      asyncInit?: () => Promise<void>,
    ): PassEntry => ({
      id,
      module: {
        ...(flag ? { flag } : {}),
        default: () => {
          const pass: RenderPass = {
            name: id,
            order,
            async init() {
              events.push(`init:${id}`);
              if (asyncInit) await asyncInit();
            },
            setRing(ring) {
              events.push(`setRing:${id}:${ring.ends ?? 'rim'}`);
            },
            encode() {},
            destroy() {
              events.push(`destroy:${id}`);
            },
          };
          return pass;
        },
      },
    });

    const passes: PassEntry[] = [
      makeMockEntry('core-sky', 260),
      makeMockEntry('endcap-veil', 375, CLOSED_CYLINDER_AUTO_FLAGS[0]),
      makeMockEntry('oneill-mirror-glint', 371, CLOSED_CYLINDER_AUTO_FLAGS[1]),
      makeMockEntry('axial-beams', 345, CLOSED_CYLINDER_AUTO_FLAGS[2]),
      makeMockEntry('cylinder-cityglow', 355, CLOSED_CYLINDER_AUTO_FLAGS[3]),
      makeMockEntry('habitat-lights', 292, CLOSED_CYLINDER_AUTO_FLAGS[4]),
    ];

    const onPassesCalls: string[][] = [];
    const fake = makeFrameCapableFakeGpu();
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(['no-axial-beams']),
      quality: 'low',
      passes,
      gpu: fake.gpu,
      onPasses(mounted) {
        onPassesCalls.push(mounted.map((p) => p.name));
      },
    });
    const openRing = debugRing();
    const closedRing = { ...openRing, ends: 'caps' as const, bands: 6 };
    const flushAsync = async () => {
      for (let i = 0; i < 20; i++) {
        await Promise.resolve();
      }
    };

    try {
      await r.start();
      // 1. Open ring -> zero closed-cylinder passes instantiated.
      r.setRing(openRing);
      await flushAsync();
      expect(r.stats.passes).toEqual(['core-sky']);
      expect(events).toEqual(['init:core-sky']);

      // 2. Runtime switch to closed cylinder -> auto-mounts cylinder stack (honoring no-axial-beams opt-out)
      //    and preserves open-ring core-sky via setRing without re-initializing it.
      r.setRing(closedRing);
      await flushAsync();
      expect(r.stats.passes).toEqual([
        'core-sky',
        'habitat-lights',
        'cylinder-cityglow',
        'oneill-mirror-glint',
        'endcap-veil',
      ]);
      expect(events.filter((e) => e === 'init:core-sky')).toHaveLength(1);
      expect(events).toContain('setRing:core-sky:caps');

      // 3. Switching back to open ring destroys auto-mounted cylinder passes cleanly while keeping core-sky.
      r.setRing(openRing);
      await flushAsync();
      expect(r.stats.passes).toEqual(['core-sky']);
      expect(events).toContain('destroy:endcap-veil');
      expect(events).toContain('destroy:oneill-mirror-glint');
      expect(events).toContain('destroy:cylinder-cityglow');
      expect(events).toContain('destroy:habitat-lights');
      expect(onPassesCalls.at(-1)).toEqual(['core-sky']);
    } finally {
      r.destroy();
    }

    // 4. Rapid setRing(caps) -> setRing(open) mid-async-init destroys stale cylinder pass without mounting.
    let resolveSlow!: () => void;
    const slowPromise = new Promise<void>((res) => {
      resolveSlow = res;
    });
    const staleEvents: string[] = [];
    const raceFake = makeFrameCapableFakeGpu();
    const racePasses: PassEntry[] = [
      {
        id: 'core-sky',
        module: {
          default: () => ({
            name: 'core-sky',
            order: 260,
            async init() {},
            setRing() {},
            encode() {},
            destroy() {},
          }),
        },
      },
      {
        id: 'endcap-veil',
        module: {
          flag: 'endcap-veil',
          default: () => ({
            name: 'endcap-veil',
            order: 375,
            async init() {
              staleEvents.push('init-start');
              await slowPromise;
              staleEvents.push('init-end');
            },
            setRing() {},
            encode() {},
            destroy() {
              staleEvents.push('destroy');
            },
          }),
        },
      },
    ];
    const r2 = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: racePasses,
      gpu: raceFake.gpu,
    });
    try {
      await r2.start();
      r2.setRing(openRing);
      await flushAsync();
      expect(r2.stats.passes).toEqual(['core-sky']);

      r2.setRing(closedRing);
      await flushAsync();
      expect(staleEvents).toEqual(['init-start']);
      // Switch back to open ring before async init resolves.
      r2.setRing(openRing);
      resolveSlow();
      await flushAsync();
      expect(r2.stats.passes).toEqual(['core-sky']);
      expect(staleEvents).toEqual(['init-start', 'init-end', 'destroy']);
    } finally {
      r2.destroy();
    }

    // 5. Booting directly onto a closed cylinder with zero flags auto-activates the full stack.
    const r3 = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes,
      gpu: fake.gpu,
    });
    try {
      await r3.start();
      r3.setRing(closedRing);
      await flushAsync();
      expect(r3.stats.passes).toEqual([
        'core-sky',
        'habitat-lights',
        'axial-beams',
        'cylinder-cityglow',
        'oneill-mirror-glint',
        'endcap-veil',
      ]);
    } finally {
      r3.destroy();
    }
  });

  it('does not revive passes dropped in setRing, encode, failed init, or mid-mount activeRing mismatch', async () => {
    const flushAsync = async () => {
      for (let i = 0; i < 20; i++) {
        await Promise.resolve();
      }
    };
    const openRing = debugRing();
    const closedRing = { ...openRing, ends: 'caps' as const, bands: 6 };
    const closedRingAlt = { ...closedRing, radiusM: closedRing.radiusM + 100 };

    // 1. Pass throwing in setRing() + pass throwing in encode() + pass failing async init():
    //    none are revived immediately or across subsequent setRing() transitions.
    let setRingFailInits = 0;
    let encodeFailInits = 0;
    let initFailAttempts = 0;
    let setRingFailDestroys = 0;
    const onPassesHistory: string[][] = [];
    const passes: PassEntry[] = [
      {
        id: 'core-sky',
        module: {
          default: () => ({
            name: 'core-sky',
            order: 260,
            async init() {},
            setRing() {},
            encode() {},
            destroy() {},
          }),
        },
      },
      {
        id: 'set-ring-fail',
        module: {
          default: () => ({
            name: 'set-ring-fail',
            order: 270,
            async init() {
              setRingFailInits++;
            },
            setRing(ring) {
              if (ring.ends === 'caps') throw new Error('simulated setRing throw');
            },
            encode() {},
            destroy() {
              setRingFailDestroys++;
            },
          }),
        },
      },
      {
        id: 'encode-fail',
        module: {
          default: () => ({
            name: 'encode-fail',
            order: 280,
            async init() {
              encodeFailInits++;
            },
            setRing() {},
            encode() {
              throw new Error('simulated encode throw');
            },
            destroy() {},
          }),
        },
      },
      {
        id: 'init-fail',
        module: {
          flag: CLOSED_CYLINDER_AUTO_FLAGS[0],
          default: () => ({
            name: 'init-fail',
            order: 375,
            async init() {
              initFailAttempts++;
              throw new Error('simulated init throw');
            },
            setRing() {},
            encode() {},
            destroy() {},
          }),
        },
      },
    ];

    const fake = makeFrameCapableFakeGpu();
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes,
      gpu: fake.gpu,
      onPasses(mounted) {
        onPassesHistory.push(mounted.map((p) => p.name));
      },
    });

    try {
      await r.start();
      r.setRing(openRing);
      await flushAsync();
      expect(r.stats.passes).toEqual(['core-sky', 'set-ring-fail', 'encode-fail']);

      // Encode failure drops encode-fail permanently for this device lifecycle.
      r.frame(0);
      expect(r.stats.passes).toEqual(['core-sky', 'set-ring-fail']);

      // Transition to closed ring: set-ring-fail throws & drops; init-fail fails init();
      // neither set-ring-fail, encode-fail, nor init-fail is revived on this or later setRing() calls.
      r.setRing(closedRing);
      await flushAsync();
      expect(r.stats.passes).toEqual(['core-sky']);
      expect(setRingFailDestroys).toBe(1);
      expect(onPassesHistory.at(-1)).toEqual(['core-sky']);

      r.setRing(closedRingAlt);
      await flushAsync();
      r.setRing(openRing);
      await flushAsync();
      expect(r.stats.passes).toEqual(['core-sky']);
      expect(setRingFailInits).toBe(1);
      expect(encodeFailInits).toBe(1);
      expect(initFailAttempts).toBe(1);
    } finally {
      r.destroy();
    }

    // 2. Pass newly mounted in #mountAdditionalPasses whose setRing(activeRing) throws is
    //    dropped cleanly, not reported as active, and not revived later.
    let resolveSlowMount!: () => void;
    const slowMount = new Promise<void>((res) => {
      resolveSlowMount = res;
    });
    let lateFailInits = 0;
    let lateFailDestroys = 0;
    const raceFake = makeFrameCapableFakeGpu();
    const racePasses: PassEntry[] = [
      {
        id: 'core-sky',
        module: {
          default: () => ({
            name: 'core-sky',
            order: 260,
            async init() {},
            setRing() {},
            encode() {},
            destroy() {},
          }),
        },
      },
      {
        id: 'late-setring-fail',
        module: {
          flag: CLOSED_CYLINDER_AUTO_FLAGS[0],
          default: () => ({
            name: 'late-setring-fail',
            order: 375,
            async init() {
              lateFailInits++;
              await slowMount;
            },
            setRing(ring) {
              if (ring.radiusM !== closedRing.radiusM) {
                throw new Error('simulated activeRing setRing throw');
              }
            },
            encode() {},
            destroy() {
              lateFailDestroys++;
            },
          }),
        },
      },
    ];
    const r2 = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: racePasses,
      gpu: raceFake.gpu,
    });
    try {
      await r2.start();
      r2.setRing(openRing);
      await flushAsync();
      r2.setRing(closedRing);
      await flushAsync();
      resolveSlowMount();
      await flushAsync();
      r2.setRing(closedRingAlt);
      await flushAsync();
      expect(r2.stats.passes).toEqual(['core-sky']);
      expect(lateFailDestroys).toBe(1);
      r2.setRing(closedRing);
      await flushAsync();
      expect(r2.stats.passes).toEqual(['core-sky']);
      expect(lateFailInits).toBe(1);
    } finally {
      r2.destroy();
    }
  });

  it('initializes passes in parallel up to PASS_INIT_CONCURRENCY without error-scope interleaving, isolating failures and cleaning up mid-batch destroy (#5009)', async () => {
    const ring = debugRing();
    const closedRing = { ...ring, ends: 'caps' as const, bands: 6 };

    // 1. 20 async passes run with exact peak concurrency === PASS_INIT_CONCURRENCY (8),
    //    balanced synchronous gpuErrorScope push/pop (depth never > 2, always 0 across awaits),
    //    isolated sync + async failures, and deterministic pass.order mount ordering.
    let active = 0;
    let peakActive = 0;
    let scopeDepth = 0;
    let maxScopeDepth = 0;
    let scopeBalanced = true;
    const pendingResolvers: Array<() => void> = [];
    const destroyedIds = new Set<string>();
    const initCounts = new Map<string, number>();

    const fake = makeFrameCapableFakeGpu();
    const rawAdapter = await fake.gpu.requestAdapter();
    const rawDevice = await rawAdapter?.requestDevice();
    if (!rawDevice) throw new Error('expected fake device');
    const origPush = rawDevice.pushErrorScope.bind(rawDevice);
    const origPop = rawDevice.popErrorScope.bind(rawDevice);
    rawDevice.pushErrorScope = (filter: GPUErrorFilter) => {
      scopeDepth++;
      if (scopeDepth > maxScopeDepth) maxScopeDepth = scopeDepth;
      origPush(filter);
    };
    rawDevice.popErrorScope = () => {
      if (scopeDepth <= 0) scopeBalanced = false;
      scopeDepth--;
      return origPop();
    };

    const batchEntries: PassEntry[] = [];
    for (let i = 0; i < 20; i++) {
      const id = `p-${String(i).padStart(2, '0')}`;
      // Reverse order so sortPassesInOrder is exercised deterministically.
      const order = 500 - i;
      batchEntries.push({
        id,
        module: {
          default: () => ({
            name: id,
            order,
            init() {
              initCounts.set(id, (initCounts.get(id) ?? 0) + 1);
              if (i === 3) throw new Error('sync init throw');
              active++;
              if (active > peakActive) peakActive = active;
              return new Promise<void>((res, rej) => {
                pendingResolvers.push(() => {
                  // Synchronous gpuErrorScope must already have popped before this async settle.
                  if (scopeDepth !== 0) scopeBalanced = false;
                  active--;
                  if (i === 7) rej(new Error('async init reject'));
                  else res();
                });
              });
            },
            setRing() {},
            encode() {},
            destroy() {
              destroyedIds.add(id);
            },
          }),
        },
      });
    }

    const obsErrors: Array<{ d?: Record<string, unknown> }> = [];
    stopObs();
    initObs({
      thread: 'render',
      dev: true,
      port: {
        postMessage(batch: { records?: Array<{ k: string; d?: Record<string, unknown> }> }) {
          for (const rec of batch?.records ?? []) {
            if (rec.k === 'error') obsErrors.push({ d: rec.d });
          }
        },
      } as unknown as MessagePort,
    });
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: batchEntries,
      gpu: fake.gpu,
    });
    r.setRing(ring);
    const startP = r.start();

    // Drain wave by wave: each wave should hold up to PASS_INIT_CONCURRENCY concurrent inits.
    const flushTicks = async () => {
      for (let t = 0; t < 8; t++) await Promise.resolve();
    };
    let waves = 0;
    while (waves < 10) {
      await flushTicks();
      if (pendingResolvers.length === 0) break;
      waves++;
      const batch = pendingResolvers.splice(0, pendingResolvers.length);
      for (const fn of batch) fn();
    }
    await startP;

    expect(PASS_INIT_CONCURRENCY).toBe(8);
    expect(peakActive).toBe(PASS_INIT_CONCURRENCY);
    // 19 async passes (1 threw synchronously) finish in ceil(19/8) = 3 parallel waves, not 19 serial turns.
    expect(waves).toBeLessThanOrEqual(4);
    expect(scopeBalanced).toBe(true);
    expect(scopeDepth).toBe(0);
    // Every pass.init sync slice pushes 2 scopes (out-of-memory + validation) and pops before yielding.
    expect(maxScopeDepth).toBe(2);
    // 18 healthy passes mount sorted by ascending `order` (p-19 .. p-00 omitting p-03 and p-07).
    expect(r.stats.passes).toHaveLength(18);
    expect(r.stats.passes).not.toContain('p-03');
    expect(r.stats.passes).not.toContain('p-07');
    expect(r.stats.passes[0]).toBe('p-19');
    expect(r.stats.passes[17]).toBe('p-00');
    expect(destroyedIds.has('p-03')).toBe(true);
    expect(destroyedIds.has('p-07')).toBe(true);
    flushObs();
    const initErrs = obsErrors.filter(
      (rec) => rec.d?.kind === 'render.pass' && rec.d?.phase === 'init',
    );
    expect(initErrs.length).toBeGreaterThanOrEqual(2);
    r.destroy();

    // 2. Mid-batch destroy() cancels queued passes (> PASS_INIT_CONCURRENCY) and destroys every
    //    already-resolved AND in-flight pass without leaks.
    const cancelResolvers: Array<() => void> = [];
    let cancelInstantiated = 0;
    let cancelDestroyed = 0;
    const cancelEntries: PassEntry[] = Array.from({ length: 16 }, (_, i) => ({
      id: `c-${i}`,
      module: {
        default: () => {
          cancelInstantiated++;
          return {
            name: `c-${i}`,
            order: 100 + i,
            init() {
              if (i < 2) return Promise.resolve();
              return new Promise<void>((res) => {
                cancelResolvers.push(res);
              });
            },
            setRing() {},
            encode() {},
            destroy() {
              cancelDestroyed++;
            },
          };
        },
      },
    }));
    const fake2 = makeFrameCapableFakeGpu();
    const r2 = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: cancelEntries,
      gpu: fake2.gpu,
    });
    r2.setRing(ring);
    const startP2 = r2.start();
    await flushTicks();
    // 2 resolved immediately + 8 in-flight workers = 10 instantiated; remaining 6 never start after destroy().
    expect(cancelInstantiated).toBe(PASS_INIT_CONCURRENCY + 2);
    r2.destroy();
    for (const fn of cancelResolvers.splice(0, cancelResolvers.length)) fn();
    await expect(startP2).rejects.toThrow('renderer destroyed during start');
    expect(cancelInstantiated).toBe(PASS_INIT_CONCURRENCY + 2);
    expect(cancelDestroyed).toBe(cancelInstantiated);

    // 3. #mountAdditionalPasses also initializes closed-cylinder passes concurrently.
    let addActive = 0;
    let addPeak = 0;
    const addResolvers: Array<() => void> = [];
    const cylEntries: PassEntry[] = [
      {
        id: 'base',
        module: {
          default: () => ({
            name: 'base',
            order: 200,
            async init() {},
            setRing() {},
            encode() {},
            destroy() {},
          }),
        },
      },
      ...CLOSED_CYLINDER_AUTO_FLAGS.slice(0, 4).map((flag, i) => ({
        id: `cyl-${i}`,
        module: {
          flag,
          default: () => ({
            name: `cyl-${i}`,
            order: 350 + i,
            init() {
              addActive++;
              if (addActive > addPeak) addPeak = addActive;
              return new Promise<void>((res) => {
                addResolvers.push(() => {
                  addActive--;
                  res();
                });
              });
            },
            setRing() {},
            encode() {},
            destroy() {},
          }),
        },
      })),
    ];
    const fake3 = makeFrameCapableFakeGpu();
    const r3 = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: cylEntries,
      gpu: fake3.gpu,
    });
    try {
      await r3.start();
      r3.setRing(ring);
      await flushTicks();
      expect(r3.stats.passes).toEqual(['base']);

      r3.setRing(closedRing);
      await flushTicks();
      expect(addPeak).toBe(4);
      for (const fn of addResolvers.splice(0, addResolvers.length)) fn();
      await flushTicks();
      expect(r3.stats.passes).toEqual(['base', 'cyl-0', 'cyl-1', 'cyl-2', 'cyl-3']);
    } finally {
      r3.destroy();
    }
  });

  it('treats instance-loss pass-init rejections as one device loss: no per-pass error storm, workers stop, one recovery, no submits on the lost device (#5163)', async () => {
    const ring = debugRing();
    const fake = makeFrameCapableFakeGpu();
    const baseAdapter = await fake.gpu.requestAdapter();
    if (!baseAdapter) throw new Error('expected fake adapter');
    const baseDevice = await baseAdapter.requestDevice();
    // Each recovery gets its own device object, as a real browser would hand out.
    const devices: GPUDevice[] = [];
    const submits = new Map<GPUDevice, number>();
    const uncapturedListeners = new Map<GPUDevice, (ev: unknown) => void>();
    const gpu = {
      requestAdapter: async () => ({
        ...baseAdapter,
        features: baseAdapter.features,
        limits: baseAdapter.limits,
        info: baseAdapter.info,
        requestDevice: async () => {
          const d = Object.create(baseDevice) as GPUDevice;
          const queue = Object.create(baseDevice.queue) as GPUQueue;
          queue.submit = () => {
            submits.set(d, (submits.get(d) ?? 0) + 1);
          };
          Object.defineProperty(d, 'queue', { value: queue });
          Object.defineProperty(d, 'addEventListener', {
            value: (type: string, fn: (ev: unknown) => void) => {
              if (type === 'uncapturederror') uncapturedListeners.set(d, fn);
            },
          });
          devices.push(d);
          return d;
        },
      }),
      getPreferredCanvasFormat: () => 'bgra8unorm',
    } as unknown as GPU;

    let firstDeviceInits = 0;
    let destroyed = 0;
    const entries: PassEntry[] = Array.from({ length: 20 }, (_, i) => ({
      id: `l-${String(i).padStart(2, '0')}`,
      module: {
        default: () => ({
          name: `l-${String(i).padStart(2, '0')}`,
          order: 100 + i,
          async init(device: GPUDevice) {
            if (device === devices[0]) {
              firstDeviceInits++;
              await Promise.resolve();
              throw new Error('A valid external Instance reference no longer exists.');
            }
          },
          setRing() {},
          encode() {},
          destroy() {
            destroyed++;
          },
        }),
      },
    }));

    const records: Array<{ k: string; n?: string; d?: Record<string, unknown> }> = [];
    stopObs();
    initObs({
      thread: 'render',
      dev: true,
      port: {
        postMessage(batch: {
          records?: Array<{ k: string; n?: string; d?: Record<string, unknown> }>;
        }) {
          for (const rec of batch?.records ?? []) records.push(rec);
        },
      } as unknown as MessagePort,
    });
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: entries,
      gpu,
    });
    try {
      r.setRing(ring);
      await r.start();
      for (let t = 0; t < 40 && r.stats.passes.length < 20; t++) await Promise.resolve();
      for (let t = 0; t < 40 && r.stats.passes.length < 20; t++) {
        await new Promise((res) => setTimeout(res, 0));
      }

      // Only the in-flight wave ever started on the lost device; the rest never began there.
      expect(firstDeviceInits).toBeLessThanOrEqual(PASS_INIT_CONCURRENCY);
      expect(r.stats.recoveries).toBe(1);
      expect(devices).toHaveLength(2);
      // The recovered device mounted every pass.
      expect(r.stats.passes).toHaveLength(20);
      flushObs();
      const initErrors = records.filter(
        (rec) => rec.k === 'error' && rec.d?.kind === 'render.pass' && rec.d?.phase === 'init',
      );
      expect(initErrors).toHaveLength(0);
      const detected = records.filter(
        (rec) => rec.k === 'event' && rec.n === 'render.device-loss-detected',
      );
      expect(detected).toHaveLength(1);

      // Frames render on the recovered device, never on the lost one.
      r.frame(1000);
      r.frame(1016);
      expect(submits.get(devices[0] as GPUDevice) ?? 0).toBe(0);
      expect(submits.get(devices[1] as GPUDevice) ?? 0).toBe(2);

      // A loss-shaped uncaptured error on the live device latches it at once: no further submits.
      uncapturedListeners.get(devices[1] as GPUDevice)?.({
        error: { message: 'Instance dropped in popErrorScope' },
      });
      const before = submits.get(devices[1] as GPUDevice) ?? 0;
      r.frame(1033);
      expect(submits.get(devices[1] as GPUDevice) ?? 0).toBe(before);
    } finally {
      r.destroy();
      stopObs();
    }
    expect(destroyed).toBeGreaterThan(0);
  });

  it('skips HullFrameGate-suppressed passes across all frame hooks outside the ring, resets history once per side change before any pass runs, and keeps postPassIndex & GpuTimer segments aligned (#5174)', async () => {
    const ring = debugRing();
    const fake = makeFrameCapableFakeGpu({
      timestamps: true,
      timestampDurationNs: (label) => {
        if (label === 'hull' || label === 'shared-color-pass') return 1_200_000;
        if (label === 'post') return 400_000;
        if (label === 'terrain') return 3_000_000;
        return 100_000;
      },
    });
    const hull = new HullPass();
    const events: string[] = [];
    const counts = new Map<string, number>();
    const bump = (key: string) => {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      events.push(key);
    };
    let postSawOutputView = 0;

    const makeTrackedPass = (
      name: string,
      order: number,
      hooks: {
        uniforms?: boolean;
        shadows?: boolean;
        prepass?: boolean;
        preComposite?: boolean;
        draw?: boolean;
      } = {},
    ): PassEntry => ({
      id: name,
      module: {
        default: () => {
          const pass: FrameHookPass = {
            name,
            order,
            async init() {},
            setRing() {},
            resetHistory() {
              bump(`${name}.reset`);
            },
            encode(ctx) {
              bump(`${name}.encode`);
              if (name === 'post' && (ctx as { outputView?: unknown }).outputView) {
                postSawOutputView++;
              }
              if (hooks.draw) {
                const rp = ctx.encoder.beginRenderPass({
                  label: name,
                  colorAttachments: [
                    {
                      view: ctx.colorView,
                      loadOp: 'load',
                      storeOp: 'store',
                    },
                  ],
                });
                rp.end();
              }
            },
            destroy() {},
          };
          if (hooks.uniforms) {
            pass.prepareFrameUniforms = () => bump(`${name}.uniforms`);
          }
          if (hooks.shadows) {
            pass.prepareShadows = () => bump(`${name}.shadows`);
          }
          if (hooks.prepass) {
            pass.preparePrepass = () => bump(`${name}.prepass`);
          }
          if (hooks.preComposite) {
            pass.preparePreComposite = () => bump(`${name}.preComposite`);
          }
          return pass;
        },
      },
    });

    const entries: PassEntry[] = [
      makeTrackedPass('atmosphere-hifi', PASS_ORDER.prepare, { uniforms: true }),
      makeTrackedPass('shadows', PASS_ORDER.shadows, { shadows: true }),
      makeTrackedPass('prepass', PASS_ORDER.prepass),
      makeTrackedPass('terrain', PASS_ORDER.terrain, {
        uniforms: true,
        prepass: true,
        draw: true,
      }),
      makeTrackedPass('clouds', PASS_ORDER.clouds, { uniforms: true, preComposite: true }),
      makeTrackedPass('sky', PASS_ORDER.sky),
      makeTrackedPass('water', PASS_ORDER.water),
      { id: 'hull', module: { default: () => hull } },
      makeTrackedPass('resolve', PASS_ORDER.resolve, { preComposite: true }),
      makeTrackedPass('post', PASS_ORDER.post, { uniforms: true, draw: true }),
      makeTrackedPass('debug', PASS_ORDER.debug),
    ];

    const r = new Renderer({
      size: { width: 64, height: 32 },
      flags: new Set(['render-hifi', 'hull-walk']),
      quality: 'low',
      passes: entries,
      gpu: fake.gpu,
    });
    try {
      await r.start();
      r.setRing(ring);
      await new Promise((res) => setTimeout(res, 0));

      // Frame 1 (inside): every inside pass runs, hull does not draw, no side-change reset.
      r.frame(1000);
      for (const name of [
        'atmosphere-hifi',
        'shadows',
        'prepass',
        'terrain',
        'clouds',
        'sky',
        'water',
        'resolve',
        'post',
        'debug',
      ]) {
        expect(counts.get(`${name}.encode`)).toBe(1);
      }
      expect(counts.get('atmosphere-hifi.uniforms')).toBe(1);
      expect(counts.get('shadows.shadows')).toBe(1);
      expect(counts.get('terrain.uniforms')).toBe(1);
      expect(counts.get('clouds.uniforms')).toBe(1);
      expect(counts.get('clouds.preComposite')).toBe(1);
      expect(counts.get('resolve.preComposite')).toBe(1);
      expect(counts.get('post.uniforms')).toBe(1);
      expect(hull.stats.lastDrawCalls).toBe(0);
      expect(postSawOutputView).toBe(1);
      expect(counts.get('terrain.reset') ?? 0).toBe(0);
      expect(counts.get('resolve.reset') ?? 0).toBe(0);

      // Move outside: suppressed passes skip every hook; history resets ONCE before any hook runs.
      events.length = 0;
      counts.clear();
      hull.setHullView({
        active: true,
        pos: { ts0: 0, s: 0, u: 0, h: -2002 },
        yaw: 0,
        pitch: -0.2,
        fovRad: 1,
      });

      // Run 4 outside frames so at least one GpuTimer-timed frame flushes while outside.
      for (let f = 0; f < 4; f++) {
        r.frame(1016 + f * 16);
      }
      for (let t = 0; t < 10; t++) await Promise.resolve();

      // Suppressed passes had zero calls across all 4 outside frames.
      for (const name of [
        'atmosphere-hifi',
        'shadows',
        'prepass',
        'terrain',
        'clouds',
        'sky',
        'water',
      ]) {
        expect(counts.get(`${name}.encode`) ?? 0).toBe(0);
        expect(counts.get(`${name}.uniforms`) ?? 0).toBe(0);
        expect(counts.get(`${name}.shadows`) ?? 0).toBe(0);
        expect(counts.get(`${name}.prepass`) ?? 0).toBe(0);
        expect(counts.get(`${name}.preComposite`) ?? 0).toBe(0);
      }
      // Kept passes ran every outside frame, and post still received outputView (postPassIndex intact).
      expect(counts.get('resolve.preComposite')).toBe(4);
      expect(counts.get('resolve.encode')).toBe(4);
      expect(counts.get('post.uniforms')).toBe(4);
      expect(counts.get('post.encode')).toBe(4);
      expect(counts.get('debug.encode')).toBe(4);
      expect(postSawOutputView).toBe(5);
      expect(hull.stats.lastDrawCalls).toBe(1);

      // History reset fired EXACTLY ONCE across the 4 outside frames, BEFORE any pass ran.
      expect(counts.get('terrain.reset')).toBe(1);
      expect(counts.get('resolve.reset')).toBe(1);
      expect(counts.get('post.reset')).toBe(1);
      const firstNonResetIdx = events.findIndex((e) => !e.endsWith('.reset'));
      expect(firstNonResetIdx).toBeGreaterThan(0);
      expect(events.slice(firstNonResetIdx).some((e) => e.endsWith('.reset'))).toBe(false);

      // GpuTimer recorded hull & post under their true pass names (not shifted indices), while
      // skipped terrain began no GPU passes on the outside timed frame and emitted no sample (#5608).
      const hullHist = obs.hist('gpu.hull').summary();
      const postHist = obs.hist('gpu.post').summary();
      const terrainHist = obs.hist('gpu.terrain').summary();
      expect(hullHist.count).toBeGreaterThanOrEqual(1);
      expect(hullHist.max).toBeGreaterThan(1.1);
      expect(hullHist.max).toBeLessThan(1.3);
      expect(postHist.count).toBeGreaterThanOrEqual(1);
      expect(postHist.max).toBeGreaterThan(0.3);
      expect(postHist.max).toBeLessThan(0.5);
      expect(terrainHist.count).toBe(0);

      // Return inside: history resets ONCE BEFORE inside passes (< 760) run, and all passes resume.
      events.length = 0;
      counts.clear();
      hull.setHullView(null);
      r.frame(1100);
      expect(counts.get('terrain.reset')).toBe(1);
      expect(counts.get('resolve.reset')).toBe(1);
      const firstBackInsideWork = events.findIndex((e) => !e.endsWith('.reset'));
      expect(firstBackInsideWork).toBeGreaterThan(0);
      expect(events.slice(firstBackInsideWork).some((e) => e.endsWith('.reset'))).toBe(false);
      expect(counts.get('atmosphere-hifi.uniforms')).toBe(1);
      expect(counts.get('shadows.shadows')).toBe(1);
      expect(counts.get('terrain.encode')).toBe(1);
      expect(counts.get('clouds.preComposite')).toBe(1);
      expect(counts.get('post.encode')).toBe(1);
      expect(hull.stats.lastDrawCalls).toBe(0);
    } finally {
      r.destroy();
      stopObs();
    }
  });

  it('drops a faulting frame-gate pass cleanly and resets history when an active outside gate drops (#5174)', async () => {
    const ring = debugRing();
    const fake = makeFrameCapableFakeGpu();
    let terrainEncodes = 0;
    let terrainResets = 0;
    let throwInEncode = false;
    const gate = new HullFrameGate();

    const entries: PassEntry[] = [
      {
        id: 'terrain',
        module: {
          default: () =>
            ({
              name: 'terrain',
              order: PASS_ORDER.terrain,
              async init() {},
              setRing() {},
              resetHistory() {
                terrainResets++;
              },
              encode() {
                terrainEncodes++;
              },
              destroy() {},
            }) as FrameHookPass,
        },
      },
      {
        id: 'hull',
        module: {
          default: () => ({
            name: 'hull',
            order: PASS_ORDER.resolve - 40,
            outside: true,
            gate,
            async init() {},
            setRing() {},
            encode() {
              if (throwInEncode) throw new Error('simulated hull encode fault');
            },
            destroy() {},
          }),
        },
      },
    ];

    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: entries,
      gpu: fake.gpu,
    });
    try {
      await r.start();
      r.setRing(ring);
      await new Promise((res) => setTimeout(res, 0));

      // Frame 1: outside gate active -> terrain skipped, 1 transition reset.
      r.frame(1000);
      expect(terrainEncodes).toBe(0);
      expect(terrainResets).toBe(1);

      // Frame 2: hull throws in encode -> dropped, schedules history reset for next frame.
      throwInEncode = true;
      r.frame(1016);
      expect(r.stats.passes).toEqual(['terrain']);

      // Frame 3: terrain resumes with a fresh history reset.
      r.frame(1032);
      expect(terrainEncodes).toBe(1);
      expect(terrainResets).toBe(2);
    } finally {
      r.destroy();
    }

    // A gate pass whose setOutside() throws is dropped cleanly before pass encoding proceeds.
    const fake2 = makeFrameCapableFakeGpu();
    let terrainRuns2 = 0;
    const r2 = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: [
        {
          id: 'terrain',
          module: {
            default: () => ({
              name: 'terrain',
              order: PASS_ORDER.terrain,
              async init() {},
              setRing() {},
              encode() {
                terrainRuns2++;
              },
              destroy() {},
            }),
          },
        },
        {
          id: 'broken-gate',
          module: {
            default: () => ({
              name: 'broken-gate',
              order: PASS_ORDER.resolve - 40,
              outside: true,
              gate: {
                outside: false,
                setOutside() {
                  throw new Error('simulated gate sync fault');
                },
                shouldEncode() {
                  return true;
                },
              },
              async init() {},
              setRing() {},
              encode() {},
              destroy() {},
            }),
          },
        },
      ],
      gpu: fake2.gpu,
    });
    try {
      await r2.start();
      r2.setRing(ring);
      await new Promise((res) => setTimeout(res, 0));
      r2.frame(1000);
      expect(r2.stats.passes).toEqual(['terrain']);
      expect(terrainRuns2).toBe(1);
    } finally {
      r2.destroy();
    }
  });
});

describe('isDeviceLossError (#5163)', () => {
  it('recognises Dawn instance/device-loss rejections and nothing else', async () => {
    const { isDeviceLossError } = await import('./renderer.ts');
    expect(
      isDeviceLossError(new Error('A valid external Instance reference no longer exists.')),
    ).toBe(true);
    expect(
      isDeviceLossError({ name: 'OperationError', message: 'Instance dropped in popErrorScope' }),
    ).toBe(true);
    expect(isDeviceLossError('Device is lost')).toBe(true);
    expect(isDeviceLossError(new Error('DXGI_ERROR_DEVICE_REMOVED'))).toBe(true);
    expect(isDeviceLossError(new Error('DXGI_ERROR_DEVICE_HUNG'))).toBe(true);
    expect(isDeviceLossError(new Error('DXGI_ERROR_DEVICE_RESET'))).toBe(true);
    expect(
      isDeviceLossError(new Error('[Invalid CommandBuffer] is invalid due to a previous error.')),
    ).toBe(false);
    expect(isDeviceLossError(new Error('shader compile failed'))).toBe(false);
    expect(isDeviceLossError(null)).toBe(false);
    expect(
      isDeviceLossError({
        get message() {
          throw new Error('boom');
        },
      }),
    ).toBe(false);
  });
});

describe('device-loss recovery retries (#5315)', () => {
  function makeLossRecoverableGpu(adapterScript: Array<'ok' | 'null-adapter' | 'device-removed'>): {
    gpu: GPU;
    loseFirst: (info?: Partial<GPUDeviceLostInfo>) => void;
    requestAdapterCalls: () => number;
  } {
    let adapterCalls = 0;
    let firstLose: ((info: GPUDeviceLostInfo) => void) | null = null;
    const makeDevice = (isFirst: boolean): GPUDevice => {
      let resolveLost!: (info: GPUDeviceLostInfo) => void;
      const lost = new Promise<GPUDeviceLostInfo>((res) => {
        resolveLost = res;
      });
      if (isFirst) firstLose = resolveLost;
      return {
        features: new Set(),
        limits: { maxTextureDimension2D: 8192 },
        lost,
        addEventListener() {},
        removeEventListener() {},
        createTexture: () => ({ destroy() {} }),
        createBuffer: () => ({ setLabel() {}, destroy() {} }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createComputePipeline: () => ({}),
        createRenderPipeline: () => ({}),
        createCommandEncoder: () => ({
          beginComputePass: () => ({ end() {} }),
          beginRenderPass: () => ({ end() {} }),
          finish: () => ({}),
        }),
        queue: { writeBuffer() {}, submit() {} },
        pushErrorScope() {},
        popErrorScope: async () => null,
        destroy() {},
      } as unknown as GPUDevice;
    };

    const gpu = {
      getPreferredCanvasFormat: () => 'bgra8unorm' as GPUTextureFormat,
      async requestAdapter(): Promise<GPUAdapter | null> {
        const outcome = adapterScript[adapterCalls] ?? 'ok';
        adapterCalls++;
        if (outcome === 'null-adapter') return null;
        const isFirst = adapterCalls === 1;
        return {
          features: new Set(),
          info: { vendor: 'test', architecture: 'test', device: '', description: '' },
          async requestDevice(): Promise<GPUDevice> {
            if (outcome === 'device-removed') {
              throw new Error('OperationError: DXGI_ERROR_DEVICE_REMOVED');
            }
            return makeDevice(isFirst);
          },
        } as unknown as GPUAdapter;
      },
    } as unknown as GPU;

    return {
      gpu,
      loseFirst: (info) =>
        firstLose?.({
          reason: info?.reason ?? 'unknown',
          message: info?.message ?? 'TDR',
        } as unknown as GPUDeviceLostInfo),
      requestAdapterCalls: () => adapterCalls,
    };
  }

  it('retries with backoff after transient null-adapter and DXGI_ERROR_DEVICE_REMOVED until recovery succeeds', async () => {
    const records: Array<{ k: string; n?: string; d?: Record<string, unknown> }> = [];
    stopObs();
    initObs({
      thread: 'render',
      dev: true,
      port: {
        postMessage(batch: {
          records?: Array<{ k: string; n?: string; d?: Record<string, unknown> }>;
        }) {
          for (const rec of batch?.records ?? []) records.push(rec);
        },
      } as unknown as MessagePort,
    });
    const fake = makeLossRecoverableGpu(['ok', 'device-removed', 'null-adapter', 'ok']);
    const fatals: string[] = [];
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: fake.gpu,
      recoveryRetryDelaysMs: [0, 5, 5],
      onFatal: (reason) => fatals.push(reason),
    });
    try {
      await r.start();
      const firstDevice = r.device;
      expect(firstDevice).not.toBeNull();
      fake.loseFirst({ reason: 'unknown', message: 'DXGI_ERROR_DEVICE_HUNG' });
      for (let i = 0; i < 40 && (r.device === null || r.device === firstDevice); i++) {
        await new Promise((res) => setTimeout(res, 5));
      }
      expect(fatals).toEqual([]);
      expect(r.device).not.toBeNull();
      expect(r.device).not.toBe(firstDevice);
      expect(r.stats.recoveries).toBe(1);
      expect(fake.requestAdapterCalls()).toBe(4);
      flushObs();
      const recovered = records.find((rec) => rec.k === 'event' && rec.n === 'gpu.recovered');
      expect(recovered?.d?.retries).toBe(2);
    } finally {
      r.destroy();
      stopObs();
    }
  });

  it('cancels recovery cleanly on destroy() without emitting render.fatal', async () => {
    const fake = makeLossRecoverableGpu(['ok', 'null-adapter', 'null-adapter', 'null-adapter']);
    const fatals: string[] = [];
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: fake.gpu,
      recoveryRetryDelaysMs: [50, 50],
      onFatal: (reason) => fatals.push(reason),
    });
    await r.start();
    fake.loseFirst();
    await new Promise((res) => setTimeout(res, 5));
    r.destroy();
    await new Promise((res) => setTimeout(res, 30));
    expect(fatals).toEqual([]);
    expect(r.device).toBeNull();
  });

  it('reports non-misleading post-loss adapter unavailability when all recreate retries exhaust', async () => {
    const fake = makeLossRecoverableGpu(['ok', 'null-adapter', 'null-adapter', 'null-adapter']);
    const fatals: string[] = [];
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu: fake.gpu,
      recoveryRetryDelaysMs: [0, 0],
      onFatal: (reason) => fatals.push(reason),
    });
    try {
      await r.start();
      fake.loseFirst({ reason: 'unknown', message: 'DXGI_ERROR_DEVICE_HUNG' });
      for (let i = 0; i < 40 && fatals.length === 0; i++) {
        await new Promise((res) => setTimeout(res, 5));
      }
      expect(fatals).toHaveLength(1);
      expect(fatals[0]).toContain('GPU device could not be recreated after device loss');
      expect(fatals[0]).toContain('graphics adapter unavailable');
      expect(fatals[0]).not.toContain('no WebGPU adapter');
    } finally {
      r.destroy();
    }
  });

  it('destroyAsync() marks the device destroyed, destroys in-flight setup devices, and awaits device.lost (#5942)', async () => {
    const records: Array<{ k: string; n?: string; msg?: string }> = [];
    stopObs();
    initObs({
      thread: 'render',
      dev: true,
      port: {
        postMessage(batch: { records?: Array<{ k: string; n?: string; msg?: string }> }) {
          for (const rec of batch?.records ?? []) records.push(rec);
        },
      } as unknown as MessagePort,
    });

    let resolveDeviceLost!: (info: GPUDeviceLostInfo) => void;
    let resolveRequestDevice!: (device: GPUDevice) => void;
    let destroyedCalls = 0;
    const listeners = new Map<string, (ev: Event) => void>();
    const fakeDevice = {
      features: new Set<string>(),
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
      lost: new Promise<GPUDeviceLostInfo>((res) => {
        resolveDeviceLost = res;
      }),
      addEventListener(type: string, fn: (ev: Event) => void) {
        listeners.set(type, fn);
      },
      removeEventListener() {},
      createBuffer: () => ({ destroy() {} }),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: () => ({}),
      createSampler: () => ({}),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      queue: { writeBuffer() {}, submit() {} },
      pushErrorScope() {},
      popErrorScope: async () => null,
      destroy() {
        destroyedCalls++;
      },
    } as unknown as GPUDevice;

    const gpu = {
      getPreferredCanvasFormat: () => 'bgra8unorm' as GPUTextureFormat,
      async requestAdapter(): Promise<GPUAdapter> {
        return {
          features: new Set(),
          info: { vendor: 'test', architecture: 'test', device: '', description: '' },
          requestDevice: () =>
            new Promise<GPUDevice>((res) => {
              resolveRequestDevice = res;
            }),
        } as unknown as GPUAdapter;
      },
    } as unknown as GPU;

    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(),
      quality: 'low',
      passes: [],
      gpu,
    });

    const startPromise = r.start().catch((err) => err);
    await Promise.resolve();
    let destroySettled = false;
    const destroyDone = r.destroyAsync().then(() => {
      destroySettled = true;
    });

    // Resolve requestDevice while destroyAsync() is waiting: the returned device must be
    // marked destroyed, destroyed, and destroyAsync must wait until device.lost resolves.
    resolveRequestDevice(fakeDevice);
    await startPromise;
    await Promise.resolve();
    expect(destroyedCalls).toBe(1);
    expect(destroySettled).toBe(false);

    listeners.get('uncapturederror')?.({
      error: { message: '[Invalid Texture] is invalid due to a previous error.' },
    } as unknown as Event);
    resolveDeviceLost({
      reason: 'unknown',
      message: 'A valid external Instance reference no longer exists.',
    } as GPUDeviceLostInfo);
    await destroyDone;
    expect(destroySettled).toBe(true);
    flushObs();
    expect(records.filter((rec) => rec.k === 'error')).toHaveLength(0);
    expect(records.some((rec) => rec.k === 'event' && rec.n === 'gpu.destroyed')).toBe(true);
    stopObs();
  });

  describe('swapchain safety (#6193, #6516)', () => {
    function makeSwapchainHarness(initialWidth: number, initialHeight: number) {
      let w = initialWidth;
      let h = initialHeight;
      let widthWrites = 0;
      let configured: Record<string, unknown> | null = null;
      let configureCalls = 0;
      let failConfigure = false;
      let throwOnGetTexture = false;
      let swapTexture: { width?: number; height?: number; createView?: () => unknown } = {
        width: 0,
        height: 0,
        createView: () => ({}),
      };
      let commandEncoderCalls = 0;
      let submitCalls = 0;
      const scopeStack: Array<GPUError | null> = [];
      let uncapturedErrors = 0;
      let nextValidationError: string | null = null;

      const recordValidationError = (message: string) => {
        if (scopeStack.length > 0) {
          if (scopeStack[scopeStack.length - 1] === null) {
            scopeStack[scopeStack.length - 1] = { message } as GPUError;
          }
        } else {
          uncapturedErrors++;
        }
      };

      const fakeDevice = {
        features: new Set<string>(),
        limits: { maxTextureDimension2D: 4096 },
        lost: new Promise<GPUDeviceLostInfo>(() => {}),
        addEventListener() {},
        removeEventListener() {},
        createBuffer: () => ({ destroy() {} }),
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createBindGroup: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipeline: () => ({}),
        createSampler: () => ({}),
        createTexture: () => ({ createView: () => ({}), destroy() {} }),
        createCommandEncoder() {
          commandEncoderCalls++;
          return {
            beginRenderPass: () => ({
              setPipeline() {},
              setBindGroup() {},
              setViewport() {},
              setScissorRect() {},
              draw() {},
              end() {},
            }),
            finish: () => {
              if (nextValidationError) recordValidationError('[Invalid CommandBuffer]');
              return {};
            },
          };
        },
        queue: {
          writeBuffer() {},
          submit() {
            if (nextValidationError) {
              recordValidationError('[Queue].Submit([[Invalid CommandBuffer]])');
              nextValidationError = null;
            }
            submitCalls++;
          },
        },
        pushErrorScope() {
          scopeStack.push(null);
        },
        popErrorScope: async () => scopeStack.pop() ?? null,
        destroy() {},
      } as unknown as GPUDevice;

      const gpu = {
        getPreferredCanvasFormat: () => 'bgra8unorm' as GPUTextureFormat,
        async requestAdapter(): Promise<GPUAdapter> {
          return {
            features: new Set(),
            info: { vendor: 'test', architecture: 'test', device: '', description: '' },
            requestDevice: async () => fakeDevice,
          } as unknown as GPUAdapter;
        },
      } as unknown as GPU;

      const context = {
        configure(c: Record<string, unknown>) {
          if (failConfigure) throw new Error('context unconfigurable');
          configureCalls++;
          configured = c;
        },
        unconfigure() {
          configured = null;
        },
        getConfiguration: () => configured,
        getCurrentTexture() {
          if (throwOnGetTexture) throw new DOMException('invalid swapchain', 'InvalidStateError');
          return swapTexture;
        },
      };
      const canvas = {
        get width() {
          return w;
        },
        set width(v: number) {
          widthWrites++;
          w = v;
        },
        get height() {
          return h;
        },
        set height(v: number) {
          h = v;
        },
        getContext: () => context,
      } as unknown as OffscreenCanvas;

      return {
        canvas,
        gpu,
        recordValidationError,
        setDimensions(nextW: number, nextH: number) {
          w = nextW;
          h = nextH;
        },
        get width() {
          return w;
        },
        get widthWrites() {
          return widthWrites;
        },
        get configureCalls() {
          return configureCalls;
        },
        setConfigured(v: Record<string, unknown> | null) {
          configured = v;
        },
        setFailConfigure(v: boolean) {
          failConfigure = v;
        },
        setThrowOnGetTexture(v: boolean) {
          throwOnGetTexture = v;
        },
        setSwapTexture(tex: { width?: number; height?: number; createView?: () => unknown }) {
          swapTexture = tex;
        },
        setNextValidationError(msg: string | null) {
          nextValidationError = msg;
        },
        get commandEncoderCalls() {
          return commandEncoderCalls;
        },
        get submitCalls() {
          return submitCalls;
        },
        get uncapturedErrors() {
          return uncapturedErrors;
        },
      };
    }

    function withWebGpuGlobals<T>(fn: () => Promise<T>): Promise<T> {
      const prevStage = globalThis.GPUShaderStage;
      const prevBufUsage = globalThis.GPUBufferUsage;
      const prevTexUsage = globalThis.GPUTextureUsage;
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
        TEXTURE_BINDING: 0x04,
      };
      return fn().finally(() => {
        (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
        (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevBufUsage;
        (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = prevTexUsage;
      });
    }

    it('skips encoding when swap texture is unavailable across 0x0, unconfigured, resize, or teardown (#6193)', async () => {
      const h = makeSwapchainHarness(1280, 720);
      await withWebGpuGlobals(async () => {
        const r = new Renderer({
          canvas: h.canvas,
          size: { width: 1280, height: 720 },
          flags: new Set(),
          quality: 'low',
          passes: [],
          gpu: h.gpu,
        });
        await r.start();
        // Matching canvas extent avoids redundant OffscreenCanvas width writes at boot.
        expect(h.widthWrites).toBe(0);

        // 0x0 canvas must not encode or submit.
        h.setDimensions(0, 0);
        r.frame(10);
        expect(h.commandEncoderCalls).toBe(0);
        expect(h.submitCalls).toBe(0);

        // Restored canvas dimensions with an invalid 0x0 texture or throwing context still skips safely.
        h.setDimensions(1280, 720);
        r.frame(20);
        expect(h.commandEncoderCalls).toBe(0);

        h.setThrowOnGetTexture(true);
        h.setSwapTexture({ width: 1280, height: 720, createView: () => ({}) });
        r.frame(30);
        expect(h.commandEncoderCalls).toBe(0);

        // Dropped configuration where reconfigure throws skips safely.
        h.setThrowOnGetTexture(false);
        h.setConfigured(null);
        h.setFailConfigure(true);
        r.frame(40);
        expect(h.commandEncoderCalls).toBe(0);

        // Recovering configuration + valid texture submits normally; redundant resize is a no-op.
        h.setFailConfigure(false);
        r.resize(1280, 720, 1);
        expect(h.widthWrites).toBe(0);
        r.frame(50);
        expect(h.commandEncoderCalls).toBe(1);
        expect(h.submitCalls).toBe(1);

        // Teardown prevents subsequent frame() or resize() calls from encoding or mutating canvas.
        r.destroy();
        r.resize(800, 600, 1);
        expect(h.width).toBe(1280);
        r.frame(60);
        expect(h.commandEncoderCalls).toBe(1);
        expect(h.submitCalls).toBe(1);
      });
    });

    it('skips stale swapchain dimensions and recovers from transient Invalid Texture across DPR resize (#6516)', async () => {
      const h = makeSwapchainHarness(1297, 582);
      h.setSwapTexture({ width: 1297, height: 582, createView: () => ({}) });
      await withWebGpuGlobals(async () => {
        const r = new Renderer({
          canvas: h.canvas,
          size: { width: 1297, height: 582 },
          flags: new Set(),
          quality: 'low',
          passes: [],
          gpu: h.gpu,
        });
        await r.start();
        const bootConfigures = h.configureCalls;
        r.frame(10);
        expect(h.commandEncoderCalls).toBe(1);
        expect(h.submitCalls).toBe(1);
        expect(h.uncapturedErrors).toBe(0);

        // Step DPR down: 997.5x447.5 @ 0.8 -> 798x358.
        r.resize(997.5, 447.5, 0.8);
        expect(h.configureCalls).toBe(bootConfigures + 1);

        // Frame 1: stale 1297x582 swapchain texture must be skipped before encoder/submit.
        r.frame(20);
        expect(h.commandEncoderCalls).toBe(1);
        expect(h.submitCalls).toBe(1);
        expect(h.configureCalls).toBe(bootConfigures + 2);

        // Frame 2: driver returns 798x358 Invalid Texture during transition -> caught by error scope, 0 uncaptured errors, triggers reconfigure.
        const invalidMsg =
          '[Invalid Texture] is invalid due to a previous error. - While calling [Invalid Texture].CreateView([TextureViewDescriptor]).';
        h.setNextValidationError(invalidMsg);
        h.setSwapTexture({
          width: 798,
          height: 358,
          createView: () => {
            h.recordValidationError(invalidMsg);
            return {};
          },
        });
        r.frame(30);
        await Promise.resolve();
        expect(h.uncapturedErrors).toBe(0);
        expect(h.configureCalls).toBe(bootConfigures + 3);

        // Frame 3: recovered valid 798x358 texture renders cleanly with 0 uncaptured errors.
        h.setSwapTexture({ width: 798, height: 358, createView: () => ({}) });
        r.frame(40);
        expect(h.uncapturedErrors).toBe(0);
        expect(h.submitCalls).toBe(3);
      });
    });
  });
});
