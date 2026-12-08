// Lifecycle, GPU resource leak, async init-vs-destroy race, and readback recovery tests (#668)
// covering AtmosphereHifiPass, HifiSkyPass, AtmosphereHifiApplyPass, AtmospherePass, and DebugGridPass.
import type { FrameContext } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import debugGridFactory from '../debug/pass.ts';
import { debugRing } from '../debug/ring.ts';
import { AtmosphereHifiApplyPass } from './apply-pass.ts';
import { HifiSkyPass } from './hifi-sky-pass.ts';
import { createAtmosphereHifiPass, replaces as hifiAtmosReplaces } from './pass.ts';

interface TrackedResource {
  readonly label: string;
  destroyed: boolean;
  mapped: boolean;
  unmapCalls: number;
}

interface MockDeviceHarness {
  readonly device: GPUDevice;
  readonly buffers: TrackedResource[];
  readonly textures: TrackedResource[];
  readonly pendingPipelines: Array<() => void>;
  throwOnGetMappedRange: boolean;
  flushPipelines(): void;
}

function makeMockDevice(deferPipelines = false): MockDeviceHarness {
  // Ensure WebGPU stage/usage globals exist under Node Vitest.
  const g = globalThis as Record<string, unknown>;
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  g.GPUBufferUsage ??= {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
    QUERY_RESOLVE: 512,
  };
  g.GPUTextureUsage ??= {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    STORAGE_BINDING: 8,
    RENDER_ATTACHMENT: 16,
  };
  g.GPUMapMode ??= { READ: 1, WRITE: 2 };

  const buffers: TrackedResource[] = [];
  const textures: TrackedResource[] = [];
  const pendingPipelines: Array<() => void> = [];

  const harness: MockDeviceHarness = {
    device: null as unknown as GPUDevice,
    buffers,
    textures,
    pendingPipelines,
    throwOnGetMappedRange: false,
    flushPipelines(): void {
      while (pendingPipelines.length > 0) {
        const resolve = pendingPipelines.shift();
        resolve?.();
      }
    },
  };

  const makePipelineAsync = () => {
    if (!deferPipelines) return Promise.resolve({} as GPURenderPipeline & GPUComputePipeline);
    return new Promise<GPURenderPipeline & GPUComputePipeline>((resolve) => {
      pendingPipelines.push(() => resolve({} as GPURenderPipeline & GPUComputePipeline));
    });
  };

  const noopPass = () => ({
    setPipeline() {},
    setBindGroup() {},
    draw() {},
    dispatchWorkgroups() {},
    end() {},
  });

  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createBuffer(desc: GPUBufferDescriptor): GPUBuffer {
      const rec: TrackedResource = {
        label: desc.label ?? 'buffer',
        destroyed: false,
        mapped: false,
        unmapCalls: 0,
      };
      buffers.push(rec);
      const backing = new ArrayBuffer(desc.size);
      return {
        label: rec.label,
        destroy() {
          rec.destroyed = true;
          rec.mapped = false;
        },
        async mapAsync() {
          if (rec.destroyed) throw new Error('buffer destroyed');
          rec.mapped = true;
        },
        getMappedRange() {
          if (harness.throwOnGetMappedRange) throw new Error('device lost during readback');
          return backing;
        },
        unmap() {
          rec.mapped = false;
          rec.unmapCalls++;
        },
      } as unknown as GPUBuffer;
    },
    createTexture(desc: GPUTextureDescriptor): GPUTexture {
      const rec: TrackedResource = {
        label: desc.label ?? 'texture',
        destroyed: false,
        mapped: false,
        unmapCalls: 0,
      };
      textures.push(rec);
      return {
        label: rec.label,
        createView() {
          return { label: `${rec.label} view` } as GPUTextureView;
        },
        destroy() {
          rec.destroyed = true;
        },
      } as unknown as GPUTexture;
    },
    createSampler() {
      return {} as GPUSampler;
    },
    createBindGroupLayout() {
      return {} as GPUBindGroupLayout;
    },
    createBindGroup() {
      return {} as GPUBindGroup;
    },
    createPipelineLayout() {
      return {} as GPUPipelineLayout;
    },
    createShaderModule() {
      return {} as GPUShaderModule;
    },
    createComputePipelineAsync: makePipelineAsync,
    createRenderPipelineAsync: makePipelineAsync,
    createRenderPipeline() {
      return {} as GPURenderPipeline;
    },
    createCommandEncoder() {
      return {
        beginRenderPass: noopPass,
        beginComputePass: noopPass,
        copyBufferToBuffer() {},
        finish() {
          return {} as GPUCommandBuffer;
        },
      } as unknown as GPUCommandEncoder;
    },
    queue: {
      writeBuffer() {},
      writeTexture() {},
      submit() {},
      onSubmittedWorkDone() {
        return Promise.resolve();
      },
    },
  } as unknown as GPUDevice;

  (harness as { device: GPUDevice }).device = device;
  return harness;
}

function makeFakeFrameCtx(device: GPUDevice, ring = debugRing()): FrameContext {
  return {
    encoder: device.createCommandEncoder(),
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: {} as GPUBuffer,
    width: 640,
    height: 360,
    timeS: 0,
    dtS: 1 / 60,
    quality: 'high',
    ring,
    origin: { ts0: 0, s: 0, u: 0, h: 0, absS: 0 },
    view: { ts0: 0, s: 0, u: 0, h: 100, yawRad: 0, pitchRad: 0, fovRad: 1 },
  } as unknown as FrameContext;
}

describe('render atmosphere / atmosphere-hifi / debug lifecycle & guards (#668)', () => {
  it('destroys prior GPU resources on re-init and fences mid-init destroy in AtmosphereHifiPass', async () => {
    const ring = debugRing();
    const mock = makeMockDevice(false);
    const pass = createAtmosphereHifiPass();

    await pass.init(mock.device, ring);
    const firstBuffers = mock.buffers.slice();
    const firstTextures = mock.textures.slice();
    expect(firstBuffers.length).toBe(3);
    expect(firstTextures.length).toBe(4);

    // Re-init must destroy every previously allocated buffer & texture.
    await pass.init(mock.device, ring);
    expect(firstBuffers.every((b) => b.destroyed)).toBe(true);
    expect(firstTextures.every((t) => t.destroyed)).toBe(true);

    // setDials ignores NaN/Infinity and clamps negatives to >= 0.
    pass.setDials({ hazeScale: Number.NaN, archBrightness: -3 });
    expect(pass.resources?.archBrightness).toBe(0);

    pass.destroy();
    expect(mock.buffers.every((b) => b.destroyed)).toBe(true);
    expect(mock.textures.every((t) => t.destroyed)).toBe(true);

    // Destroy mid-init must cancel pending async pipeline writes.
    const deferred = makeMockDevice(true);
    const pass2 = createAtmosphereHifiPass();
    const initP = pass2.init(deferred.device, ring);
    expect(deferred.pendingPipelines.length).toBe(1);
    pass2.destroy();
    deferred.flushPipelines();
    await initP;
    expect(pass2.resources).toBeNull();
    expect(deferred.buffers.every((b) => b.destroyed)).toBe(true);
    expect(deferred.textures.every((t) => t.destroyed)).toBe(true);
  });

  it('unmaps SkyLight staging buffer and recovers readbackPending when getMappedRange throws', async () => {
    const ring = debugRing();
    const mock = makeMockDevice(false);
    mock.throwOnGetMappedRange = true;
    const pass = createAtmosphereHifiPass();
    await pass.init(mock.device, ring);

    const staging = mock.buffers.find((b) => b.label.includes('readback'));
    expect(staging).toBeDefined();

    pass.encode(makeFakeFrameCtx(mock.device, ring));
    // Flush microtask + promise chain for async SkyLight readback.
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(staging?.mapped).toBe(false);
    expect(staging?.unmapCalls).toBe(1);

    // Next readback succeeds after error recovery.
    mock.throwOnGetMappedRange = false;
    pass.invalidate();
    pass.encode(makeFakeFrameCtx(mock.device, ring));
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(staging?.mapped).toBe(false);
    expect(staging?.unmapCalls).toBe(2);

    pass.destroy();
  });

  it('destroys prior resources on re-init and fences mid-init destroy in HifiSkyPass, AtmosphereHifiApplyPass, AtmospherePass, and DebugGridPass', async () => {
    const ring = debugRing();

    // 1. HifiSkyPass re-init + mid-init destroy.
    const prepMock = makeMockDevice(false);
    const prep = createAtmosphereHifiPass();
    await prep.init(prepMock.device, ring);
    const skyMock = makeMockDevice(false);
    const hifiSky = new HifiSkyPass(prep);
    await hifiSky.init(skyMock.device, ring);
    const firstSkyBufs = skyMock.buffers.slice();
    const firstSkyTexs = skyMock.textures.slice();
    expect(firstSkyBufs.length).toBeGreaterThan(0);
    expect(firstSkyTexs.length).toBeGreaterThan(0);
    await hifiSky.init(skyMock.device, ring);
    expect(firstSkyBufs.every((b) => b.destroyed)).toBe(true);
    expect(firstSkyTexs.every((t) => t.destroyed)).toBe(true);
    hifiSky.destroy();
    expect(skyMock.buffers.every((b) => b.destroyed)).toBe(true);
    expect(skyMock.textures.every((t) => t.destroyed)).toBe(true);

    const skyDef = makeMockDevice(true);
    const hifiSky2 = new HifiSkyPass(prep);
    const skyInitP = hifiSky2.init(skyDef.device, ring);
    hifiSky2.destroy();
    skyDef.flushPipelines();
    await skyInitP;
    expect(skyDef.textures.length).toBe(0);
    expect(skyDef.buffers.every((b) => b.destroyed)).toBe(true);

    // 2. AtmosphereHifiApplyPass mid-init destroy.
    const applyDef = makeMockDevice(true);
    const applyPass = new AtmosphereHifiApplyPass(prep);
    const applyInitP = applyPass.init(applyDef.device, ring);
    applyPass.destroy();
    applyDef.flushPipelines();
    await applyInitP;
    prep.destroy();

    // 3. AtmospherePass re-init + mid-init destroy.
    const atmoMock = makeMockDevice(false);
    const atmo = createAtmospherePass();
    await atmo.init(atmoMock.device, ring);
    const firstAtmoBufs = atmoMock.buffers.slice();
    const firstAtmoTexs = atmoMock.textures.slice();
    expect(firstAtmoBufs.length).toBe(3);
    expect(firstAtmoTexs.length).toBe(4);
    await atmo.init(atmoMock.device, ring);
    expect(firstAtmoBufs.every((b) => b.destroyed)).toBe(true);
    expect(firstAtmoTexs.every((t) => t.destroyed)).toBe(true);
    atmo.destroy();
    expect(atmoMock.buffers.every((b) => b.destroyed)).toBe(true);
    expect(atmoMock.textures.every((t) => t.destroyed)).toBe(true);

    // 4. DebugGridPass mid-init destroy must NOT allocate an orphaned uniform buffer.
    const dbgDef = makeMockDevice(true);
    const dbg = debugGridFactory();
    const dbgInitP = dbg.init(dbgDef.device, ring);
    dbg.destroy();
    dbgDef.flushPipelines();
    await dbgInitP;
    expect(dbgDef.buffers.length).toBe(0);

    // DebugGridPass re-init destroys prior uniform buffer.
    const dbgMock = makeMockDevice(false);
    await dbg.init(dbgMock.device, ring);
    const firstDbgBufs = dbgMock.buffers.slice();
    expect(firstDbgBufs.length).toBe(1);
    await dbg.init(dbgMock.device, ring);
    expect(firstDbgBufs.every((b) => b.destroyed)).toBe(true);
    dbg.destroy();
    expect(dbgMock.buffers.every((b) => b.destroyed)).toBe(true);

    // debugRing guards non-finite / non-positive circumferenceM.
    const badRing = debugRing(Number.NaN);
    expect(Number.isFinite(badRing.circumferenceM) && badRing.circumferenceM > 0).toBe(true);
    expect(Number.isFinite(badRing.radiusM) && badRing.radiusM > 0).toBe(true);
    const infRing = debugRing(Number.POSITIVE_INFINITY);
    expect(Number.isFinite(infRing.circumferenceM) && infRing.circumferenceM > 0).toBe(true);
  });

  it('declares M1 sky/atmosphere replacement and spawns companionPasses matching flags (#736)', async () => {
    expect(hifiAtmosReplaces).toEqual(['sky', 'atmosphere']);
    const prep = createAtmosphereHifiPass();

    const both = prep.companionPasses(new Set(['render-sky', 'render-atmosphere', 'atmo-hifi']));
    expect(both.map((p) => p.name)).toEqual(['hifi-sky', 'atmo-hifi-apply']);
    expect(both[0]).toBeInstanceOf(HifiSkyPass);
    expect(both[1]).toBeInstanceOf(AtmosphereHifiApplyPass);

    const skyOnly = prep.companionPasses(new Set(['render-sky', 'atmo-hifi']));
    expect(skyOnly.map((p) => p.name)).toEqual(['hifi-sky']);

    const atmoOnly = prep.companionPasses(new Set(['render-atmosphere', 'atmo-hifi']));
    expect(atmoOnly.map((p) => p.name)).toEqual(['atmo-hifi-apply']);

    const neither = prep.companionPasses(new Set(['atmo-hifi']));
    expect(neither).toEqual([]);

    // HifiSkyPass.setRing refreshes the stand-in overview even after an external uploadOverview.
    const ringA = debugRing();
    const ringB = debugRing(10_000_000);
    const skyMock = makeMockDevice(false);
    const hifiSky = new HifiSkyPass(prep);
    await hifiSky.init(skyMock.device, ringA);
    hifiSky.uploadOverview({
      ringKey: 'test-ring' as never,
      width: 4,
      height: 2,
      rows: [0, 2],
      albedo: new Uint8Array(4 * 2 * 4),
      heights: new Float32Array(4 * 2),
    });
    const texCountBefore = skyMock.textures.length;
    hifiSky.setRing(ringB);
    expect(skyMock.textures.length).toBeGreaterThan(texCountBefore);
    hifiSky.destroy();
  });
});
