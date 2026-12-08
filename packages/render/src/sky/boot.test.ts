import type { FrameContext, OverviewData, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSkyPass, skyLightKindForRing } from './pass.ts';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(v: T): void;
  reject(e: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMockDevice() {
  const asyncCalls: Array<{ kind: number; def: Deferred<GPURenderPipeline> }> = [];
  const syncCalls: number[] = [];
  const setPipelines: GPURenderPipeline[] = [];
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    queue: {
      writeTexture: vi.fn(),
      writeBuffer: vi.fn(),
    },
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
    createSampler: vi.fn(() => ({}) as GPUSampler),
    createTexture: vi.fn(
      () =>
        ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(),
        }) as unknown as GPUTexture,
    ),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createRenderPipelineAsync: vi.fn((desc: GPURenderPipelineDescriptor) => {
      const kind = Number(desc.fragment?.constants?.SKY_LIGHT_KIND ?? -1);
      const def = deferred<GPURenderPipeline>();
      asyncCalls.push({ kind, def });
      return def.promise;
    }),
    createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => {
      const kind = Number(desc.fragment?.constants?.SKY_LIGHT_KIND ?? -1);
      syncCalls.push(kind);
      return { label: `sync-${kind}` } as unknown as GPURenderPipeline;
    }),
  } as unknown as GPUDevice;
  const encoder = {
    beginRenderPass: vi.fn(() => ({
      setPipeline: (p: GPURenderPipeline) => setPipelines.push(p),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    })),
  } as unknown as GPUCommandEncoder;
  return { device, encoder, asyncCalls, syncCalls, setPipelines };
}

function makeCtx(ring: RingSpec, encoder: GPUCommandEncoder): FrameContext {
  return {
    ring,
    encoder,
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: {} as GPUBuffer,
    view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0.1, fovRad: 1.2, timeS: 0 },
  } as unknown as FrameContext;
}

const savedGlobals = {
  GPUShaderStage: (globalThis as Record<string, unknown>).GPUShaderStage,
  GPUBufferUsage: (globalThis as Record<string, unknown>).GPUBufferUsage,
  GPUTextureUsage: (globalThis as Record<string, unknown>).GPUTextureUsage,
};

function installGpuConstants(): void {
  (globalThis as Record<string, unknown>).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
  (globalThis as Record<string, unknown>).GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };
  (globalThis as Record<string, unknown>).GPUTextureUsage = {
    TEXTURE_BINDING: 4,
    COPY_DST: 2,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const [k, v] of Object.entries(savedGlobals)) {
    if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
    else (globalThis as Record<string, unknown>)[k] = v;
  }
});

describe('SkyPass active-scheme async pre-warm & boot waterfall (#182)', () => {
  it('maps each lighting scheme to its specialized SKY_LIGHT_KIND index', () => {
    const great = ringSpecFromName('amber-hollow', presets.great).spec;
    const orbital = ringSpecFromName('amber-hollow', presets.orbital).spec;
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const artificial: RingSpec = {
      ...small,
      light: {
        kind: 'artificial',
        artificial: {
          kind: 'axis-line',
          dayLengthS: 86_400,
          phase: 0,
          condition: 1,
        },
      },
    };
    expect(skyLightKindForRing(great)).toBe(0);
    expect(skyLightKindForRing(orbital)).toBe(1);
    expect(skyLightKindForRing(artificial)).toBe(2);
  });

  it('awaits only the active ring scheme during init, pre-warms secondary schemes in background, and emits boot.sky_first_frame_ms once', async () => {
    installGpuConstants();
    const events: Array<{ name: string; data?: Record<string, unknown> }> = [];
    vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      events.push({ name, data });
    });

    const orbital = ringSpecFromName('amber-hollow', presets.orbital).spec;
    const great = ringSpecFromName('amber-hollow', presets.great).spec;
    const mock = makeMockDevice();
    const sky = createSkyPass();

    const initPromise = sky.init(mock.device, orbital);
    // Only the active orbital scheme (kind = 1) is queued on the boot critical path.
    expect(mock.asyncCalls.map((c) => c.kind)).toEqual([1]);

    const orbitalPipe = { label: 'async-1' } as unknown as GPURenderPipeline;
    mock.asyncCalls[0]?.def.resolve(orbitalPipe);
    await initPromise;

    // Secondary schemes (0 and 2) are kicked off asynchronously without blocking init().
    expect(mock.asyncCalls.map((c) => c.kind)).toEqual([1, 0, 2]);
    expect(mock.syncCalls).toEqual([]);

    // First frame draws immediately with the async primary pipeline and emits boot.sky_first_frame_ms once.
    sky.encode(makeCtx(orbital, mock.encoder));
    sky.encode(makeCtx(orbital, mock.encoder));
    expect(mock.setPipelines).toEqual([orbitalPipe, orbitalPipe]);
    const skyEvents = events.filter((e) => e.name === 'boot.sky_first_frame_ms');
    expect(skyEvents).toHaveLength(1);
    expect(skyEvents[0]?.data?.lightKind).toBe(1);
    expect(skyEvents[0]?.data?.overviewReady).toBe(false);

    // Switching ring lighting schemes before background warm-up resolves uses sync fallback cleanly.
    sky.setRing(great);
    sky.encode(makeCtx(great, mock.encoder));
    expect(mock.syncCalls).toEqual([0]);
    expect((mock.setPipelines.at(-1) as unknown as { label: string }).label).toBe('sync-0');

    // Late background async resolution does not overwrite the cached pipeline or throw after destroy.
    const latePipe0 = { label: 'late-async-0' } as unknown as GPURenderPipeline;
    const latePipe2 = { label: 'late-async-2' } as unknown as GPURenderPipeline;
    mock.asyncCalls[1]?.def.resolve(latePipe0);
    mock.asyncCalls[2]?.def.resolve(latePipe2);
    await Promise.resolve();
    sky.encode(makeCtx(great, mock.encoder));
    expect((mock.setPipelines.at(-1) as unknown as { label: string }).label).toBe('sync-0');

    sky.destroy();
  });

  it('records overviewReady: true when real OverviewData uploads before first sky encode', async () => {
    installGpuConstants();
    const events: Array<{ name: string; data?: Record<string, unknown> }> = [];
    vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      events.push({ name, data });
    });

    const great = ringSpecFromName('amber-hollow', presets.great).spec;
    const mock = makeMockDevice();
    const sky = createSkyPass();
    const p = sky.init(mock.device, great);
    mock.asyncCalls[0]?.def.resolve({ label: 'async-0' } as unknown as GPURenderPipeline);
    await p;

    const realOverview: OverviewData = {
      ringKey: 'test-ring',
      width: 4,
      height: 2,
      rows: [0, 2],
      albedo: new Uint8Array(4 * 2 * 4),
      heights: new Float32Array(4 * 2),
    };
    sky.uploadOverview(realOverview);
    sky.encode(makeCtx(great, mock.encoder));

    const skyEvent = events.find((e) => e.name === 'boot.sky_first_frame_ms');
    expect(skyEvent?.data?.overviewReady).toBe(true);
    expect(skyEvent?.data?.lightKind).toBe(0);
    sky.destroy();
  });
});
