// Lifecycle, GPU resource leak, async init-vs-destroy race, and readback recovery tests (#668)
// covering AtmosphereHifiPass, HifiSkyPass, AtmosphereHifiApplyPass, AtmospherePass, and DebugGridPass.
import type { FrameContext } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import debugGridFactory from '../debug/pass.ts';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SKY_BASIN_MIN_H_M } from '../sky/geometry.ts';
import { AtmosphereHifiApplyPass, HIFI_APPLY_SHADER_WGSL } from './apply-pass.ts';
import { computeHifiSkyStarCover, HIFI_SKY_SHADER_WGSL, HifiSkyPass } from './hifi-sky-pass.ts';
import { createAtmosphereHifiPass, HIFI_FROXEL_SHADER_WGSL } from './pass.ts';
import { DEFAULT_HIFI_ART_DIALS, HIFI_ATMOS_QUALITY_SETTINGS } from './tiers.ts';
import { HIFI_ATMOS_UNIFORM_FLOATS, packHifiAtmosUniforms } from './uniforms.ts';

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

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeMockDevice(deferPipelines = false): MockDeviceHarness {
  // Ensure WebGPU stage/usage globals exist under Node Vitest without leaking across files.
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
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
  });
  vi.stubGlobal('GPUTextureUsage', {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    STORAGE_BINDING: 8,
    RENDER_ATTACHMENT: 16,
  });
  vi.stubGlobal('GPUMapMode', { READ: 1, WRITE: 2 });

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

    // Destroy mid-init must cancel pending async pipeline writes (all 5 LUT pipelines launch in parallel).
    const deferred = makeMockDevice(true);
    const pass2 = createAtmosphereHifiPass();
    const initP = pass2.init(deferred.device, ring);
    expect(deferred.pendingPipelines.length).toBe(5);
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

  it('builds one hi-fi sky mip chain per replay, including partial draws and intervening patches', async () => {
    const ring = debugRing();
    const { device } = makeMockDevice(false);
    const prep = createAtmosphereHifiPass();
    await prep.init(device, ring);
    const sky = new HifiSkyPass(prep);
    await sky.init(device, ring);
    const ctx = makeFakeFrameCtx(device, ring);
    const writes: number[] = [];
    const tips: number[] = [];
    device.queue.writeTexture = (dest, data) => {
      writes.push(data.byteLength);
      if (dest.mipLevel === 12) tips.push((data as Uint8Array)[0] ?? -1);
    };
    const band = (start: number, value: number) =>
      sky.uploadOverview({
        ringKey: 'replay',
        width: 4096,
        height: 64,
        rows: [start, start + 16],
        albedo: new Uint8Array(4096 * 16 * 4).fill(value),
        heights: new Float32Array(4096 * 16),
      });

    for (const start of [48, 16, 0, 32]) band(start, start);
    sky.encode(ctx);
    sky.encode(ctx);
    expect(writes).toHaveLength(20);
    expect(writes.reduce((sum, n) => sum + n, 0)).toBe(1_922_556);
    expect(tips).toEqual([24]);

    band(0, 64);
    sky.encode(ctx);
    expect(tips).toEqual([24, 40]);
    band(16, 80);
    expect(sky.patchOverview([{ x: 0, y: 16, rgb: [255, 0, 0] }])).toBe(true);
    expect(tips[2]).toBe(56);
    const afterPatch = writes.length;
    sky.encode(ctx);
    expect(writes).toHaveLength(afterPatch);
    sky.destroy();
    prep.destroy();
  });

  it('refreshes HifiSkyPass stand-in overview on setRing after uploadOverview, avoids leaks on init/texture failure, rebuilds bindGroups on sampler/buffer swap, and guards NaN (#765)', async () => {
    const ringA = debugRing();
    const ringB = { ...ringA, seed: ringA.seed + 99n };

    const prepMock = makeMockDevice(false);
    const prep = createAtmosphereHifiPass();
    await prep.init(prepMock.device, ringA);

    // 1. setRing must upload a fresh stand-in overview even after uploadOverview() ran on Ring A.
    const mock = makeMockDevice(false);
    let writeTextureCalls = 0;
    let bindGroupCreates = 0;
    let writeBufferCalls = 0;
    const origWriteTex = mock.device.queue.writeTexture;
    mock.device.queue.writeTexture = (...args: Parameters<typeof origWriteTex>) => {
      writeTextureCalls++;
      return origWriteTex.apply(mock.device.queue, args);
    };
    const origWriteBuf = mock.device.queue.writeBuffer;
    mock.device.queue.writeBuffer = (...args: Parameters<typeof origWriteBuf>) => {
      writeBufferCalls++;
      return origWriteBuf.apply(mock.device.queue, args);
    };
    const origCreateBg = mock.device.createBindGroup;
    mock.device.createBindGroup = (...args: Parameters<typeof origCreateBg>) => {
      bindGroupCreates++;
      return origCreateBg.apply(mock.device, args);
    };

    const hifiSky = new HifiSkyPass(prep);
    await hifiSky.init(mock.device, ringA);
    hifiSky.uploadOverview({
      ringKey: 'ring-a',
      width: 64,
      height: 16,
      rows: [0, 16],
      albedo: new Uint8Array(64 * 16 * 4),
      heights: new Float32Array(64 * 16),
    });
    const writesAfterExternal = writeTextureCalls;
    hifiSky.setRing(ringB);
    expect(writeTextureCalls).toBeGreaterThan(writesAfterExternal);

    // 2. Non-finite camera/view inputs skip encode cleanly; computeHifiSkyStarCover never returns NaN.
    expect(
      Number.isFinite(
        computeHifiSkyStarCover(true, Number.NaN, 1, 0.2, 1, Number.NaN, 50_000, Number.NaN),
      ),
    ).toBe(true);
    const badCtx = makeFakeFrameCtx(mock.device, ringB);
    (badCtx.view as { u: number }).u = Number.NaN;
    const writesBeforeBad = writeBufferCalls;
    hifiSky.encode(badCtx);
    expect(writeBufferCalls).toBe(writesBeforeBad);

    // 3. Rebuilding bindGroup when lutSampler / paramsBuffer swap on AtmosphereHifiPass re-init.
    const sampler1 = { id: 's1' } as unknown as GPUSampler;
    const sampler2 = { id: 's2' } as unknown as GPUSampler;
    const params1 = { id: 'p1' } as unknown as GPUBuffer;
    const params2 = { id: 'p2' } as unknown as GPUBuffer;
    const sharedSkyView = {} as GPUTextureView;
    const sharedFroxelView = {} as GPUTextureView;
    let activeRes = {
      transmittanceView: {} as GPUTextureView,
      multiScatterView: {} as GPUTextureView,
      skyView: sharedSkyView,
      froxelView: sharedFroxelView,
      lutSampler: sampler1,
      skyLightBuffer: {} as GPUBuffer,
      skyLight: {
        up: [0, 0, 0] as [number, number, number],
        side: [0, 0, 0] as [number, number, number],
        down: [0, 0, 0] as [number, number, number],
        sunAtCam: [0, 0, 0] as [number, number, number],
      },
      paramsBuffer: params1,
      tier: 'hero' as const,
      froxelSlices: 32,
      froxelMaxDistM: 120_000,
      archBrightness: 1,
      isVacuum: false,
    };
    const fakeSource = {
      get resources() {
        return activeRes;
      },
    };
    const skyForSwap = new HifiSkyPass(fakeSource);
    await skyForSwap.init(mock.device, ringA);
    const applyForSwap = new AtmosphereHifiApplyPass(fakeSource);
    await applyForSwap.init(mock.device, ringA);

    const ctx = makeFakeFrameCtx(mock.device, ringA);
    bindGroupCreates = 0;
    skyForSwap.encode(ctx);
    applyForSwap.encode(ctx);
    expect(bindGroupCreates).toBe(2);

    // Swap lutSampler + paramsBuffer while keeping texture views identical -> both must rebuild.
    activeRes = { ...activeRes, lutSampler: sampler2, paramsBuffer: params2 };
    skyForSwap.encode(ctx);
    applyForSwap.encode(ctx);
    expect(bindGroupCreates).toBe(4);

    // 4. Async pipeline rejection must leave zero leaked GPU buffers.
    const failMock = makeMockDevice(false);
    failMock.device.createRenderPipelineAsync = () => Promise.reject(new Error('pipeline boom'));
    const failSky = new HifiSkyPass(prep);
    await expect(failSky.init(failMock.device, ringA)).rejects.toThrow('pipeline boom');
    expect(failMock.buffers.length).toBe(0);
    expect(failMock.textures.length).toBe(0);

    // 5. Partial overview texture allocation failure must destroy the already-created albedo texture.
    const partialMock = makeMockDevice(false);
    const origCreateTex = partialMock.device.createTexture;
    let texCount = 0;
    partialMock.device.createTexture = (desc: GPUTextureDescriptor) => {
      texCount++;
      if (texCount === 2) throw new Error('heights oom');
      return origCreateTex.call(partialMock.device, desc);
    };
    const partialSky = new HifiSkyPass(prep);
    await expect(partialSky.init(partialMock.device, ringA)).rejects.toThrow('heights oom');
    expect(partialMock.buffers.every((b) => b.destroyed)).toBe(true);
    expect(partialMock.textures.every((t) => t.destroyed)).toBe(true);

    hifiSky.destroy();
    skyForSwap.destroy();
    applyForSwap.destroy();
    prep.destroy();
  });

  it('clamps below-datum habitable basin cameras to positive cCyl/camH in HifiSkyPass and packHifiAtmosUniforms (#793)', async () => {
    const ring = debugRing();
    const mock = makeMockDevice(false);
    let lastSkyUniforms: Float32Array | null = null;
    mock.device.queue.writeBuffer = (
      buf: GPUBuffer,
      _offset: number,
      data: BufferSource,
      dataOffset?: number,
      size?: number,
    ) => {
      const tracked = buf as unknown as { label?: string };
      if (tracked.label === 'hifi-sky uniforms' && data instanceof ArrayBuffer) {
        const byteOff = dataOffset ?? 0;
        const byteLen = size ?? data.byteLength - byteOff;
        lastSkyUniforms = new Float32Array(data.slice(byteOff, byteOff + byteLen));
      }
    };

    const prep = createAtmosphereHifiPass();
    const hifiSky = new HifiSkyPass(prep);
    await prep.init(mock.device, ring);
    await hifiSky.init(mock.device, ring);

    const ctx = makeFakeFrameCtx(mock.device, ring);
    const belowDatumCtx = {
      ...ctx,
      view: { ...ctx.view, u: -48, h: -203.4 },
    } as unknown as FrameContext;
    prep.encode(belowDatumCtx);
    hifiSky.encode(belowDatumCtx);

    expect(lastSkyUniforms).not.toBeNull();
    const u = lastSkyUniforms as unknown as Float32Array;
    // sky.cam.y (eh) and sky.cam.w (cCyl) must stay strictly positive inside the habitable basin.
    expect(u[1]).toBeGreaterThan(0);
    expect(u[3]).toBeGreaterThan(0);

    // packHifiAtmosUniforms matches SKY_BASIN_MIN_H_M for below-datum basin cameras and leaves deep-space cameras negative.
    const out = new Float32Array(HIFI_ATMOS_UNIFORM_FLOATS);
    const lightBlock = new Float32Array(16);
    const scratch = createLightSample();
    packHifiAtmosUniforms(
      ring,
      DEFAULT_HIFI_ART_DIALS,
      HIFI_ATMOS_QUALITY_SETTINGS.hero,
      0,
      0,
      -48,
      -203.4,
      0,
      scratch,
      lightBlock,
      out,
      false,
    );
    expect(out[27]).toBeCloseTo(SKY_BASIN_MIN_H_M, 5);
    expect(out[42]).toBeGreaterThan(0);

    packHifiAtmosUniforms(
      ring,
      DEFAULT_HIFI_ART_DIALS,
      HIFI_ATMOS_QUALITY_SETTINGS.hero,
      0,
      0,
      0,
      -0.25 * ring.radiusM,
      0,
      scratch,
      lightBlock,
      out,
      false,
    );
    expect(out[27]).toBeLessThan(0);
    expect(out[42]).toBeLessThan(0);

    hifiSky.destroy();
    prep.destroy();
  });

  it('cleans up all partial GPU resources on AtmosphereHifiPass and AtmospherePass init() OOM or pipeline rejection, and preserves valid textures on resize OOM (#864)', async () => {
    const ring = debugRing();

    // 1. AtmosphereHifiPass.init(): pipeline rejection after buffer/texture creation must destroy everything and leave resources === null.
    const hifiPipeFail = makeMockDevice(false);
    let cpCalls = 0;
    hifiPipeFail.device.createComputePipelineAsync = () => {
      cpCalls++;
      if (cpCalls === 3) return Promise.reject(new Error('skyview pipeline fail'));
      return Promise.resolve({} as GPUComputePipeline);
    };
    const failHifi = createAtmosphereHifiPass();
    await expect(failHifi.init(hifiPipeFail.device, ring)).rejects.toThrow('skyview pipeline fail');
    expect(failHifi.resources).toBeNull();
    expect(hifiPipeFail.buffers.length).toBe(3);
    expect(hifiPipeFail.textures.length).toBe(4);
    expect(hifiPipeFail.buffers.every((b) => b.destroyed)).toBe(true);
    expect(hifiPipeFail.textures.every((t) => t.destroyed)).toBe(true);

    // 2. AtmosphereHifiPass.#ensureFroxelTexture() OOM on quality-tier resize must keep the existing froxel texture intact and destroy any partially created replacement on createView failure.
    const froxMock = makeMockDevice(false);
    const froxPass = createAtmosphereHifiPass();
    await froxPass.init(froxMock.device, ring);
    const origFroxelRec = froxMock.textures.find((t) => t.label === 'atmo-hifi froxel 3d');
    const origFroxelView = froxPass.resources?.froxelView;
    expect(origFroxelRec?.destroyed).toBe(false);
    expect(origFroxelView).toBeDefined();

    const origCreateTex = froxMock.device.createTexture;
    froxMock.device.createTexture = () => {
      throw new Error('froxel resize oom');
    };
    const lowCtx = { ...makeFakeFrameCtx(froxMock.device, ring), quality: 'low' as const };
    expect(() => froxPass.encode(lowCtx)).toThrow('froxel resize oom');
    expect(origFroxelRec?.destroyed).toBe(false);
    expect(froxPass.resources?.froxelView).toBe(origFroxelView);

    // createView() failure on froxel resize must destroy the new texture and keep the old one intact.
    froxMock.device.createTexture = (desc: GPUTextureDescriptor) => {
      const tex = origCreateTex.call(froxMock.device, desc);
      return {
        ...tex,
        createView() {
          throw new Error('froxel view oom');
        },
      } as unknown as GPUTexture;
    };
    expect(() => froxPass.encode(lowCtx)).toThrow('froxel view oom');
    expect(origFroxelRec?.destroyed).toBe(false);
    const failedNewFrox = froxMock.textures.at(-1);
    expect(failedNewFrox).not.toBe(origFroxelRec);
    expect(failedNewFrox?.destroyed).toBe(true);
    expect(froxPass.resources?.froxelView).toBe(origFroxelView);
    froxPass.destroy();

    // 3. HifiSkyPass.uploadOverview() OOM during runtime resize must preserve live overview textures and clean up partial replacements (both createTexture and createView throws).
    const skyMock = makeMockDevice(false);
    const prepForSky = createAtmosphereHifiPass();
    await prepForSky.init(skyMock.device, ring);
    const skyPass = new HifiSkyPass(prepForSky);
    await skyPass.init(skyMock.device, ring);
    const origAlbedoRec = skyMock.textures.find((t) => t.label === 'hifi-sky overview albedo');
    const origHeightsRec = skyMock.textures.find((t) => t.label === 'hifi-sky overview heights');
    expect(origAlbedoRec?.destroyed).toBe(false);
    expect(origHeightsRec?.destroyed).toBe(false);

    const skyOrigCreateTex = skyMock.device.createTexture;
    let resizeTexCalls = 0;
    skyMock.device.createTexture = (desc: GPUTextureDescriptor) => {
      resizeTexCalls++;
      const tex = skyOrigCreateTex.call(skyMock.device, desc);
      if (resizeTexCalls === 2) {
        return {
          ...tex,
          createView() {
            throw new Error('overview view oom');
          },
        } as unknown as GPUTexture;
      }
      return tex;
    };
    expect(() =>
      skyPass.uploadOverview({
        ringKey: 'resize-oom',
        width: 128,
        height: 16,
        rows: [0, 16],
        albedo: new Uint8Array(128 * 16 * 4),
        heights: new Float32Array(128 * 16),
      }),
    ).toThrow('overview view oom');
    // Both newly created replacement textures must be destroyed, while the original live overview textures remain intact!
    expect(origAlbedoRec?.destroyed).toBe(false);
    expect(origHeightsRec?.destroyed).toBe(false);
    const leakedReplacements = skyMock.textures.slice(-2);
    expect(leakedReplacements.every((t) => t.destroyed)).toBe(true);
    // Subsequent encode with intact original overview textures succeeds without throwing.
    expect(() => skyPass.encode(makeFakeFrameCtx(skyMock.device, ring))).not.toThrow();
    skyPass.destroy();
    prepForSky.destroy();

    // 4. AtmospherePass.init(): pipeline rejection before VRAM alloc creates 0 textures/buffers,
    // and texture OOM after pipeline compile destroys all partial textures and created buffers.
    const atmoFail = makeMockDevice(false);
    let rpCalls = 0;
    atmoFail.device.createRenderPipelineAsync = () => {
      rpCalls++;
      if (rpCalls === 2) return Promise.reject(new Error('blend pipeline fail'));
      return Promise.resolve({} as GPURenderPipeline);
    };
    const failAtmo = createAtmospherePass();
    await expect(failAtmo.init(atmoFail.device, ring)).rejects.toThrow('blend pipeline fail');
    expect(atmoFail.textures.length).toBe(0);
    expect(atmoFail.buffers.length).toBe(0);

    const atmoOom = makeMockDevice(false);
    let texCalls = 0;
    const origAtmoCreateTex = atmoOom.device.createTexture.bind(atmoOom.device);
    atmoOom.device.createTexture = ((desc: GPUTextureDescriptor) => {
      texCalls++;
      if (texCalls === 3) throw new Error('lut texture OOM');
      return origAtmoCreateTex(desc);
    }) as typeof atmoOom.device.createTexture;
    const oomAtmo = createAtmospherePass();
    await expect(oomAtmo.init(atmoOom.device, ring)).rejects.toThrow('lut texture OOM');
    expect(atmoOom.textures.length).toBe(2);
    expect(atmoOom.textures.every((t) => t.destroyed)).toBe(true);
    expect(atmoOom.buffers.every((b) => b.destroyed)).toBe(true);
  });

  it('AtmosphereHifiApplyPass specializes inside-air vs general pipelines by camera altitude and rim bounds', async () => {
    const ring = debugRing();
    const mock = makeMockDevice(false);
    const createdPipelines: Array<{ label: string; pipeline: GPURenderPipeline }> = [];
    mock.device.createRenderPipelineAsync = (desc: GPURenderPipelineDescriptor) => {
      const pipeline = { label: desc.label ?? '' } as unknown as GPURenderPipeline;
      createdPipelines.push({ label: desc.label ?? '', pipeline });
      return Promise.resolve(pipeline);
    };
    mock.device.createRenderPipeline = (desc: GPURenderPipelineDescriptor) =>
      ({ label: desc.label ?? '' }) as unknown as GPURenderPipeline;

    const usedPipelines: string[] = [];
    const prep = createAtmosphereHifiPass();
    await prep.init(mock.device, ring);
    const apply = new AtmosphereHifiApplyPass(prep);
    await apply.init(mock.device, ring);

    expect(createdPipelines.map((p) => p.label)).toEqual([
      'atmo-hifi apply',
      'atmo-hifi apply (inside-air)',
    ]);

    const makeCtxAt = (u: number, h: number): FrameContext => {
      const base = makeFakeFrameCtx(mock.device, ring);
      const origBegin = base.encoder.beginRenderPass.bind(base.encoder);
      base.encoder.beginRenderPass = (desc: GPURenderPassDescriptor) => {
        const enc = origBegin(desc);
        const origSet = enc.setPipeline.bind(enc);
        enc.setPipeline = (p: GPURenderPipeline) => {
          usedPipelines.push((p as unknown as { label?: string }).label ?? '');
          origSet(p);
        };
        return enc;
      };
      return {
        ...base,
        view: { ...base.view, u, h },
      };
    };

    // 1. Habitable altitude strictly inside air shell (debugRing has rimWallHeightM = 1000 m) -> specialized inside-air ro-depth pipeline when standalone with depthView.
    apply.encode(makeCtxAt(0, 200));
    // 2. Exosphere / at or above airThicknessM -> general ro-depth pipeline.
    apply.encode(makeCtxAt(0, 1000));
    // 3. Outside rim wall (|u| > halfW) -> general ro-depth pipeline.
    apply.encode(makeCtxAt(ring.widthM, 200));
    // 4. Non-finite camera altitude -> safe fallback to general ro-depth pipeline.
    apply.encode(makeCtxAt(0, Number.NaN));

    expect(usedPipelines).toEqual([
      'atmo-hifi apply (inside-air) [ro-depth]',
      'atmo-hifi apply [ro-depth]',
      'atmo-hifi apply [ro-depth]',
      'atmo-hifi apply [ro-depth]',
    ]);

    // 5. Depthless sharedColorPass still routes cleanly to the depthless specialized pipelines.
    const depthlessUsed: string[] = [];
    const depthlessShared = {
      encoder: {
        setViewport() {},
        setScissorRect() {},
        setPipeline(p: GPURenderPipeline) {
          depthlessUsed.push((p as unknown as { label?: string }).label ?? '');
        },
        setBindGroup() {},
        draw() {},
      } as unknown as GPURenderPassEncoder,
      hasDepth: false,
    };
    const baseShared = makeFakeFrameCtx(mock.device, ring);
    apply.encode({
      ...(baseShared as HifiFrameContext),
      view: { ...baseShared.view, u: 0, h: 200 },
      sharedColorPass: depthlessShared,
    } as HifiFrameContext);
    apply.encode({
      ...(baseShared as HifiFrameContext),
      view: { ...baseShared.view, u: 0, h: 1000 },
      sharedColorPass: depthlessShared,
    } as HifiFrameContext);
    expect(depthlessUsed).toEqual(['atmo-hifi apply (inside-air)', 'atmo-hifi apply']);

    apply.destroy();
    prep.destroy();
  });

  it('coalesces AtmosphereHifiApplyPass into depthless sharedColorPass and omits depthStencilAttachment (#736)', async () => {
    const ring = debugRing();
    const mock = makeMockDevice(false);
    const prep = createAtmosphereHifiPass();
    await prep.init(mock.device, ring);
    const apply = new AtmosphereHifiApplyPass(prep);
    await apply.init(mock.device, ring);

    const prepCtx = makeFakeFrameCtx(mock.device, ring);
    prep.encode(prepCtx);

    const beginDescs: GPURenderPassDescriptor[] = [];
    let standaloneDraws = 0;
    let standaloneEnds = 0;
    const applyEnc = {
      beginRenderPass(desc: GPURenderPassDescriptor) {
        beginDescs.push(desc);
        return {
          setPipeline() {},
          setBindGroup() {},
          draw(v: number) {
            standaloneDraws += v;
          },
          end() {
            standaloneEnds++;
          },
        } as unknown as GPURenderPassEncoder;
      },
    } as unknown as GPUCommandEncoder;

    let sharedViewports = 0;
    let sharedScissors = 0;
    let sharedDraws = 0;
    const sharedEncoder = {
      setViewport() {
        sharedViewports++;
      },
      setScissorRect() {
        sharedScissors++;
      },
      setPipeline() {},
      setBindGroup() {},
      draw(v: number) {
        sharedDraws += v;
      },
    } as unknown as GPURenderPassEncoder;

    const baseCtx: HifiFrameContext = {
      ...(prepCtx as HifiFrameContext),
      encoder: applyEnc,
    };

    // 1. Depthless sharedColorPass: draws into shared.encoder without opening a new pass.
    apply.encode({
      ...baseCtx,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
    } as HifiFrameContext);
    expect(beginDescs.length).toBe(0);
    expect(sharedViewports).toBe(1);
    expect(sharedScissors).toBe(1);
    expect(sharedDraws).toBe(3);

    // 2. Writable-depth sharedColorPass opens depthless standalone pass, whereas absent sharedColorPass
    // with depthView opens read-only-depth standalone pass for Early-Z and downstream coalescing (#6262).
    apply.encode({
      ...baseCtx,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
    } as HifiFrameContext);
    apply.encode(baseCtx);
    expect(beginDescs.length).toBe(2);
    expect(beginDescs[0]?.depthStencilAttachment).toBeUndefined();
    expect(beginDescs[1]?.depthStencilAttachment).toEqual({
      view: undefined,
      depthReadOnly: true,
    });
    expect(standaloneDraws).toBe(6);
    expect(standaloneEnds).toBe(2);

    apply.destroy();
    prep.destroy();
  });

  it('guards non-finite/invalid inputs, prevents SkyView/SkyLight NaN key latching, sanitizes uniforms, and wraps compute/render passes in try/finally (#1002)', async () => {
    const ring = debugRing();
    const mock = makeMockDevice(false);
    let writeBuffers = 0;
    const origWrite = mock.device.queue.writeBuffer.bind(mock.device.queue);
    mock.device.queue.writeBuffer = (...args: Parameters<GPUQueue['writeBuffer']>) => {
      writeBuffers++;
      return origWrite(...args);
    };

    const prep = createAtmosphereHifiPass();
    await prep.init(mock.device, ring);

    // 1. Non-finite/invalid ring/view/time on cold dirty start must skip encode without NaN-latching keys.
    const badH = makeFakeFrameCtx(mock.device, ring);
    (badH.view as { h: number }).h = Number.NaN;
    const badTime = makeFakeFrameCtx(mock.device, ring);
    (badTime as { timeS: number }).timeS = Number.NaN;
    const badRadius = makeFakeFrameCtx(mock.device, { ...ring, radiusM: 0 });
    prep.encode(badH);
    prep.encode(badTime);
    prep.encode(badRadius);
    expect(writeBuffers).toBe(0);
    expect(prep.stats.froxelUpdates).toBe(0);

    // Subsequent valid frame must rebuild cleanly (not NaN-latched).
    const goodCtx = makeFakeFrameCtx(mock.device, ring);
    prep.encode(goodCtx);
    expect(prep.stats.lutRebuilds).toBe(1);
    expect(prep.stats.skyViewRebuilds).toBe(1);
    expect(prep.stats.froxelUpdates).toBe(1);

    const higherCtx = makeFakeFrameCtx(mock.device, ring);
    (higherCtx.view as { h: number }).h = 500;
    (higherCtx as { timeS: number }).timeS = 50;
    prep.encode(higherCtx);
    expect(prep.stats.skyViewRebuilds).toBe(2);

    // Compute pass exception still ends encoder via try/finally.
    let computeEnds = 0;
    const throwComputeCtx: FrameContext = {
      ...goodCtx,
      encoder: {
        beginComputePass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {
              throw new Error('compute dispatch boom');
            },
            end() {
              computeEnds++;
            },
          } as unknown as GPUComputePassEncoder;
        },
      } as unknown as GPUCommandEncoder,
    };
    expect(() => prep.encode(throwComputeCtx)).toThrow('compute dispatch boom');
    expect(computeEnds).toBe(1);

    // 2. HifiSkyPass skips invalid ring.radiusM <= 0 / NaN and ends render pass on throw.
    const sky = new HifiSkyPass(prep);
    await sky.init(mock.device, ring);
    const writesBeforeSkyBad = writeBuffers;
    sky.encode(makeFakeFrameCtx(mock.device, { ...ring, radiusM: 0 }));
    sky.encode(makeFakeFrameCtx(mock.device, { ...ring, radiusM: Number.NaN }));
    expect(writeBuffers).toBe(writesBeforeSkyBad);

    let skyEnds = 0;
    const throwSkyCtx: FrameContext = {
      ...goodCtx,
      encoder: {
        beginRenderPass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            draw() {
              throw new Error('sky draw boom');
            },
            end() {
              skyEnds++;
            },
          } as unknown as GPURenderPassEncoder;
        },
      } as unknown as GPUCommandEncoder,
    };
    expect(() => sky.encode(throwSkyCtx)).toThrow('sky draw boom');
    expect(skyEnds).toBe(1);

    // 3. AtmosphereHifiApplyPass skips zero/sub-1px/non-finite viewports & invalid ring, and wraps pass.end().
    const apply = new AtmosphereHifiApplyPass(prep);
    await apply.init(mock.device, ring);
    let sharedViewports = 0;
    let sharedScissors = 0;
    let sharedDraws = 0;
    const sharedEnc = {
      setViewport() {
        sharedViewports++;
      },
      setScissorRect() {
        sharedScissors++;
      },
      setPipeline() {},
      setBindGroup() {},
      draw() {
        sharedDraws++;
      },
    } as unknown as GPURenderPassEncoder;

    for (const badApply of [
      { ...goodCtx, width: 0, sharedColorPass: { encoder: sharedEnc, hasDepth: false } },
      { ...goodCtx, width: 0.5, sharedColorPass: { encoder: sharedEnc, hasDepth: false } },
      { ...goodCtx, height: Number.NaN, sharedColorPass: { encoder: sharedEnc, hasDepth: false } },
      {
        ...goodCtx,
        ring: { ...ring, radiusM: 0 },
        sharedColorPass: { encoder: sharedEnc, hasDepth: false },
      },
    ]) {
      apply.encode(badApply as HifiFrameContext);
    }
    expect(sharedViewports).toBe(0);
    expect(sharedScissors).toBe(0);
    expect(sharedDraws).toBe(0);

    let applyEnds = 0;
    const throwApplyCtx: FrameContext = {
      ...goodCtx,
      encoder: {
        beginRenderPass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            draw() {
              throw new Error('apply draw boom');
            },
            end() {
              applyEnds++;
            },
          } as unknown as GPURenderPassEncoder;
        },
      } as unknown as GPUCommandEncoder,
    };
    expect(() => apply.encode(throwApplyCtx)).toThrow('apply draw boom');
    expect(applyEnds).toBe(1);

    // 4. packHifiAtmosUniforms sanitizes non-finite sunDirLocal / hazeScale / sunVisible.
    const tmpOut = new Float32Array(HIFI_ATMOS_UNIFORM_FLOATS);
    const tmpBlock = new Float32Array(16);
    const orbital = {
      ...ring,
      light: { kind: 'orbital' as const, orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
    };
    const badSample = createLightSample();
    badSample.sunDirLocal = [Number.NaN, 0, 1];
    badSample.sunVisible = Number.NaN;
    const packed = packHifiAtmosUniforms(
      orbital,
      { ...DEFAULT_HIFI_ART_DIALS, hazeScale: Number.NaN },
      HIFI_ATMOS_QUALITY_SETTINGS.hero,
      0,
      0,
      0,
      10,
      10,
      badSample,
      tmpBlock,
      tmpOut,
      false,
    );
    expect(packed.sunDir.every((v) => Number.isFinite(v))).toBe(true);
    expect(Number.isFinite(packed.sunVisible)).toBe(true);
    expect(Number.isFinite(packed.sunHorizonVis)).toBe(true);
    for (const v of tmpOut) {
      expect(Number.isFinite(v)).toBe(true);
    }

    apply.destroy();
    sky.destroy();
    prep.destroy();
  });

  it('coalesces HifiSkyPass into sharedColorPass when hasDepth is true and falls back when hasDepth is false (#794)', async () => {
    const mock = makeMockDevice();
    const ring = debugRing();
    const prep = createAtmosphereHifiPass();
    await prep.init(mock.device, ring);
    const baseCtx = makeFakeFrameCtx(mock.device, ring);
    prep.encode(baseCtx);

    const sky = new HifiSkyPass(prep);
    await sky.init(mock.device, ring);

    let ownPassBegun = 0;
    let sharedViewports = 0;
    let sharedScissors = 0;
    let sharedDraws = 0;
    const sharedEnc = {
      setViewport() {
        sharedViewports++;
      },
      setScissorRect() {
        sharedScissors++;
      },
      setPipeline() {},
      setBindGroup() {},
      draw() {
        sharedDraws++;
      },
    } as unknown as GPURenderPassEncoder;

    const trackedEnc = {
      beginRenderPass() {
        ownPassBegun++;
        return {
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        } as unknown as GPURenderPassEncoder;
      },
    } as unknown as GPUCommandEncoder;

    // 1. With sharedColorPass.hasDepth === true -> draws into shared pass without opening a new pass.
    sky.encode({
      ...baseCtx,
      encoder: trackedEnc,
      sharedColorPass: { encoder: sharedEnc, hasDepth: true },
    } as HifiFrameContext);
    expect(ownPassBegun).toBe(0);
    expect(sharedViewports).toBe(1);
    expect(sharedScissors).toBe(1);
    expect(sharedDraws).toBe(1);

    // 2. With sharedColorPass.hasDepth === false -> falls back to its own depth-tested render pass.
    sky.encode({
      ...baseCtx,
      encoder: trackedEnc,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false },
    } as HifiFrameContext);
    expect(ownPassBegun).toBe(1);
    expect(sharedDraws).toBe(1);

    // 3. WGSL invariants: vertex-hoisted rayDxLen/rayDyLen and algebraic rim-wall pre-reject.
    expect(HIFI_SKY_SHADER_WGSL).toContain('rayDxLen: vec4<f32>');
    expect(HIFI_SKY_SHADER_WGSL).toContain('rayDyLen: vec4<f32>');
    expect(HIFI_SKY_SHADER_WGSL).toContain('let wallNum = cCyl + tp * (2.0 * b - a * tp);');

    sky.destroy();
    prep.destroy();
  });

  it('uses ctx.view.timeS fallback without NaN in HifiSkyPass, skips sub-datum SkyView rebuilds, and guards dark froxels (#1242)', async () => {
    const ring = debugRing();
    const mock = makeMockDevice(false);
    let lastSkyUniforms: Float32Array | null = null;
    mock.device.queue.writeBuffer = (
      buf: GPUBuffer,
      _offset: number,
      data: BufferSource,
      dataOffset?: number,
      size?: number,
    ) => {
      const tracked = buf as unknown as { label?: string };
      if (tracked.label === 'hifi-sky uniforms' && data instanceof ArrayBuffer) {
        const byteOff = dataOffset ?? 0;
        const byteLen = size ?? data.byteLength - byteOff;
        lastSkyUniforms = new Float32Array(data.slice(byteOff, byteOff + byteLen));
      }
    };

    const prep = createAtmosphereHifiPass();
    const sky = new HifiSkyPass(prep);
    await prep.init(mock.device, ring);
    await sky.init(mock.device, ring);

    // 1. Omitted ctx.timeS falls back cleanly to ctx.view.timeS across localSun & fallback light block.
    const baseCtx = makeFakeFrameCtx(mock.device, ring);
    const viewTimeOnlyCtx = {
      ...baseCtx,
      timeS: undefined as unknown as number,
      view: { ...baseCtx.view, timeS: 120, u: -12, h: -40 },
    } as unknown as FrameContext;
    prep.encode(viewTimeOnlyCtx);
    sky.encode(viewTimeOnlyCtx);

    expect(lastSkyUniforms).not.toBeNull();
    const u = lastSkyUniforms as unknown as Float32Array;
    for (let i = 0; i < u.length; i++) {
      expect(Number.isFinite(u[i]), `hifi-sky uniform[${i}] should be finite`).toBe(true);
    }
    expect(prep.stats.skyViewRebuilds).toBe(1);

    // 2. Further vertical travel below datum inside the basin keeps clamped camH = SKY_BASIN_MIN_H_M,
    // so SkyViewLUT is NOT rebuilt unnecessarily.
    const deeperSubDatumCtx = {
      ...baseCtx,
      timeS: undefined as unknown as number,
      view: { ...baseCtx.view, timeS: 120, u: -12, h: -200 },
    } as unknown as FrameContext;
    prep.encode(deeperSubDatumCtx);
    expect(prep.stats.skyViewRebuilds).toBe(1);

    // 3. Ascending well above datum updates clamped camH and triggers SkyView rebuild normally.
    const airborneCtx = {
      ...baseCtx,
      timeS: undefined as unknown as number,
      view: { ...baseCtx.view, timeS: 120, u: -12, h: 120 },
    } as unknown as FrameContext;
    prep.encode(airborneCtx);
    expect(prep.stats.skyViewRebuilds).toBe(2);

    sky.destroy();
    prep.destroy();
  });

  it('coalesces LUT+froxel compute passes into 1 pass with a hoisted descriptor and defers froxel/overview texture retirement (#1284)', async () => {
    const ring = debugRing();
    const mock = makeMockDevice(false);
    const prep = createAtmosphereHifiPass();
    await prep.init(mock.device, ring);

    let computeBegun = 0;
    let computeEnded = 0;
    let dispatchCount = 0;
    let copyCount = 0;
    const seenPassDescs = new Set<unknown>();
    const makeTrackedEncoder = (): GPUCommandEncoder =>
      ({
        beginRenderPass: () => ({
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        }),
        beginComputePass(desc?: GPUComputePassDescriptor) {
          computeBegun++;
          seenPassDescs.add(desc);
          return {
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {
              dispatchCount++;
            },
            end() {
              computeEnded++;
            },
          } as unknown as GPUComputePassEncoder;
        },
        copyBufferToBuffer() {
          copyCount++;
        },
        finish() {
          return {} as GPUCommandBuffer;
        },
      }) as unknown as GPUCommandEncoder;

    // 1. Cold full rebuild (static LUTs + skyview + skylight + froxel) must open 1 coalesced pass.
    const ctx1 = makeFakeFrameCtx(mock.device, ring);
    prep.encode({ ...ctx1, encoder: makeTrackedEncoder(), quality: 'high' });
    expect(computeBegun).toBe(1);
    expect(computeEnded).toBe(1);
    expect(dispatchCount).toBe(5);
    expect(copyCount).toBe(1);
    expect(seenPassDescs.size).toBe(1);

    // 2. Second rebuild frame reuses the exact same hoisted GPUComputePassDescriptor instance.
    prep.setRing(ring);
    prep.encode({ ...ctx1, encoder: makeTrackedEncoder(), quality: 'high' });
    expect(computeBegun).toBe(2);
    expect(computeEnded).toBe(2);
    expect(seenPassDescs.size).toBe(1);

    // 3. Toggling high -> low defers old froxelTex destruction for 2 subsequent frames (#1284).
    const froxelBeforeToggle = mock.textures.filter((t) => t.label === 'atmo-hifi froxel 3d');
    expect(froxelBeforeToggle.length).toBe(1);
    const oldFroxel = froxelBeforeToggle[0];
    if (!oldFroxel) throw new Error('Expected initial froxel texture');
    expect(oldFroxel.destroyed).toBe(false);

    // Encode N (toggle): oldFroxel moves into retireNow (must NOT be destroyed mid-encoder).
    prep.encode({ ...ctx1, encoder: makeTrackedEncoder(), quality: 'low' });
    expect(oldFroxel.destroyed).toBe(false);

    // Encode N+1: oldFroxel shifts retireNow -> retirePrev (still alive for in-flight command buffer).
    prep.encode({ ...ctx1, encoder: makeTrackedEncoder(), quality: 'low' });
    expect(oldFroxel.destroyed).toBe(false);

    // Encode N+2: oldFroxel in retirePrev is retired and destroyed.
    prep.encode({ ...ctx1, encoder: makeTrackedEncoder(), quality: 'low' });
    expect(oldFroxel.destroyed).toBe(true);

    // Toggling back low -> high and destroying immediately drains queued retired textures.
    const lowFroxel = mock.textures.filter(
      (t) => t.label === 'atmo-hifi froxel 3d' && !t.destroyed,
    )[0];
    if (!lowFroxel) throw new Error('Expected low-tier froxel texture');
    prep.encode({ ...ctx1, encoder: makeTrackedEncoder(), quality: 'high' });
    expect(lowFroxel.destroyed).toBe(false);
    prep.destroy();
    expect(lowFroxel.destroyed).toBe(true);

    // 4. HifiSkyPass defers overview albedo & heights textures across 2 frames on resize,
    //    and reclaims queued textures immediately on destroy().
    const skyMock = makeMockDevice(false);
    const skyPrep = createAtmosphereHifiPass();
    await skyPrep.init(skyMock.device, ring);
    const sky = new HifiSkyPass(skyPrep);
    await sky.init(skyMock.device, ring);

    const oldAlbedo = skyMock.textures.filter((t) => t.label === 'hifi-sky overview albedo')[0];
    const oldHeights = skyMock.textures.filter((t) => t.label === 'hifi-sky overview heights')[0];
    if (!oldAlbedo || !oldHeights) throw new Error('Expected initial overview textures');
    expect(oldAlbedo.destroyed).toBe(false);
    expect(oldHeights.destroyed).toBe(false);

    // Resize overview dimensions (different width/height): old textures must be deferred, not destroyed.
    sky.uploadOverview({
      ringKey: 'resize-512',
      width: 512,
      height: 16,
      rows: [0, 16],
      albedo: new Uint8Array(512 * 16 * 4),
      heights: new Float32Array(512 * 16),
    });
    expect(oldAlbedo.destroyed).toBe(false);
    expect(oldHeights.destroyed).toBe(false);

    const skyCtx = makeFakeFrameCtx(skyMock.device, ring);
    skyPrep.encode(skyCtx);
    // Encode N (resize active frame): moves Now -> Prev (still alive).
    sky.encode(skyCtx);
    expect(oldAlbedo.destroyed).toBe(false);
    expect(oldHeights.destroyed).toBe(false);

    // Encode N+1: flushes Prev -> destroyed.
    sky.encode(skyCtx);
    expect(oldAlbedo.destroyed).toBe(true);
    expect(oldHeights.destroyed).toBe(true);

    // Resize again and verify destroy() drains pending retired textures immediately.
    const midAlbedo = skyMock.textures.filter(
      (t) => t.label === 'hifi-sky overview albedo' && !t.destroyed,
    )[0];
    const midHeights = skyMock.textures.filter(
      (t) => t.label === 'hifi-sky overview heights' && !t.destroyed,
    )[0];
    if (!midAlbedo || !midHeights) throw new Error('Expected resized overview textures');
    sky.uploadOverview({
      ringKey: 'resize-256',
      width: 256,
      height: 8,
      rows: [0, 8],
      albedo: new Uint8Array(256 * 8 * 4),
      heights: new Float32Array(256 * 8),
    });
    expect(midAlbedo.destroyed).toBe(false);
    expect(midHeights.destroyed).toBe(false);
    sky.destroy();
    expect(midAlbedo.destroyed).toBe(true);
    expect(midHeights.destroyed).toBe(true);
    skyPrep.destroy();
  });

  it('uses targets internal dimensions for coalesced viewports, clears standalone views on throw, and guards WGSL math (#1565)', async () => {
    const ring = debugRing();
    const mock = makeMockDevice(false);
    const prep = createAtmosphereHifiPass();
    await prep.init(mock.device, ring);
    const apply = new AtmosphereHifiApplyPass(prep);
    await apply.init(mock.device, ring);
    const sky = new HifiSkyPass(prep);
    await sky.init(mock.device, ring);

    const baseCtx = makeFakeFrameCtx(mock.device, ring);
    prep.encode(baseCtx);

    // 1. Coalesced TAA dynres viewport/scissor uses targets.internalWidth/Height over ctx.width/height.
    const applyViewports: Array<number[]> = [];
    const applyScissors: Array<number[]> = [];
    apply.encode({
      ...baseCtx,
      width: 1280,
      height: 720,
      targets: { internalWidth: 853.9, internalHeight: 480.7 } as HifiFrameContext['targets'],
      sharedColorPass: {
        hasDepth: false,
        encoder: {
          setViewport: (...args: number[]) => applyViewports.push(args),
          setScissorRect: (...args: number[]) => applyScissors.push(args),
          setPipeline() {},
          setBindGroup() {},
          draw() {},
        } as unknown as GPURenderPassEncoder,
      },
    } as HifiFrameContext);
    expect(applyViewports).toEqual([[0, 0, 853, 480, 0, 1]]);
    expect(applyScissors).toEqual([[0, 0, 853, 480]]);

    // Coalesced apply tolerates minimal mock encoders without setViewport/setScissorRect.
    let applyMinimalDraws = 0;
    apply.encode({
      ...baseCtx,
      targets: { internalWidth: Number.NaN, internalHeight: 0 } as HifiFrameContext['targets'],
      sharedColorPass: {
        hasDepth: false,
        encoder: {
          setPipeline() {},
          setBindGroup() {},
          draw() {
            applyMinimalDraws++;
          },
        } as unknown as GPURenderPassEncoder,
      },
    } as HifiFrameContext);
    expect(applyMinimalDraws).toBe(1);

    const skyViewports: Array<number[]> = [];
    const skyScissors: Array<number[]> = [];
    sky.encode({
      ...baseCtx,
      width: 1280,
      height: 720,
      targets: { internalWidth: 960.4, internalHeight: 540.9 } as HifiFrameContext['targets'],
      sharedColorPass: {
        hasDepth: true,
        encoder: {
          setViewport: (...args: number[]) => skyViewports.push(args),
          setScissorRect: (...args: number[]) => skyScissors.push(args),
          setPipeline() {},
          setBindGroup() {},
          draw() {},
        } as unknown as GPURenderPassEncoder,
      },
    } as HifiFrameContext);
    expect(skyViewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect(skyScissors).toEqual([[0, 0, 960, 540]]);

    // 2. Standalone beginRenderPass throw clears reusable attachment views in finally.
    let capturedApplyDesc: GPURenderPassDescriptor | null = null;
    expect(() =>
      apply.encode({
        ...baseCtx,
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            capturedApplyDesc = desc;
            throw new Error('simulated apply beginRenderPass failure');
          },
        } as unknown as GPUCommandEncoder,
      }),
    ).toThrow('simulated apply beginRenderPass failure');
    const applyAtts = Array.from(
      (capturedApplyDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? [],
    );
    expect(applyAtts[0]?.view).toBeUndefined();

    let capturedSkyDesc: GPURenderPassDescriptor | null = null;
    expect(() =>
      sky.encode({
        ...baseCtx,
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            capturedSkyDesc = desc;
            throw new Error('simulated sky beginRenderPass failure');
          },
        } as unknown as GPUCommandEncoder,
      }),
    ).toThrow('simulated sky beginRenderPass failure');
    const skyAtts = Array.from(
      (capturedSkyDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? [],
    );
    expect(skyAtts[0]?.view).toBeUndefined();
    expect(
      (capturedSkyDesc as GPURenderPassDescriptor | null)?.depthStencilAttachment?.view,
    ).toBeUndefined();

    // 3. WGSL guards cover singular clip.w, zero-length/solar-opposition normalize, eager select div, and depthTex clamping.
    expect(HIFI_APPLY_SHADER_WGSL).toContain('if (abs(clip1.w) > 1e-12)');
    expect(HIFI_APPLY_SHADER_WGSL).toContain('textureDimensions(depthTex, 0)');
    expect(HIFI_APPLY_SHADER_WGSL).toContain('b / max(a, 1e-12)');
    expect(HIFI_APPLY_SHADER_WGSL).not.toContain('(b / a)');

    expect(HIFI_FROXEL_SHADER_WGSL).toContain('if (abs(clip1.w) > 1e-12)');
    expect(HIFI_FROXEL_SHADER_WGSL).toContain('inverseSqrt(max(dirLen2, 1e-12))');
    expect(HIFI_FROXEL_SHADER_WGSL).not.toContain('normalize(clip1.xyz / clip1.w)');

    expect(HIFI_SKY_SHADER_WGSL).toContain('fn hskySafeUnproj');
    expect(HIFI_SKY_SHADER_WGSL).toContain('fn hskySafeNormalize');
    expect(HIFI_SKY_SHADER_WGSL).toContain('inverseSqrt(max(len2, 1e-12))');
    expect(HIFI_SKY_SHADER_WGSL).toContain('hskySafeNormalize(sunCam - dir, vec3<f32>(0.0))');
    expect(HIFI_SKY_SHADER_WGSL).toContain('(b + sq) / max(a, 1e-12)');
    expect(HIFI_SKY_SHADER_WGSL).toContain('b / max(a, 1e-12)');
    expect(HIFI_SKY_SHADER_WGSL).not.toContain('normalize(sunCam - dir)');

    apply.destroy();
    sky.destroy();
    prep.destroy();
  });

  it('coalesces AtmosphereHifiApplyPass into read-only-depth sharedColorPass with not-equal Early-Z and caches lazy ro-depth pipelines (#736)', async () => {
    const ring = debugRing();
    const mock = makeMockDevice(false);
    const createdSyncDescs: GPURenderPipelineDescriptor[] = [];
    mock.device.createRenderPipeline = (desc: GPURenderPipelineDescriptor) => {
      createdSyncDescs.push(desc);
      return { label: desc.label } as unknown as GPURenderPipeline;
    };

    const prep = createAtmosphereHifiPass();
    await prep.init(mock.device, ring);
    const apply = new AtmosphereHifiApplyPass(prep);
    await apply.init(mock.device, ring);
    expect(createdSyncDescs.length).toBe(0);

    const prepCtx = makeFakeFrameCtx(mock.device, ring);
    prep.encode(prepCtx);

    const beginDescs: GPURenderPassDescriptor[] = [];
    const applyEnc = {
      beginRenderPass(desc: GPURenderPassDescriptor) {
        beginDescs.push(desc);
        return {
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        } as unknown as GPURenderPassEncoder;
      },
    } as unknown as GPUCommandEncoder;

    const sharedPipelines: string[] = [];
    let sharedDraws = 0;
    const sharedEncoder = {
      setViewport() {},
      setScissorRect() {},
      setPipeline(p: GPURenderPipeline) {
        sharedPipelines.push((p as unknown as { label?: string }).label ?? '');
      },
      setBindGroup() {},
      draw(v: number) {
        sharedDraws += v;
      },
    } as unknown as GPURenderPassEncoder;

    const roShared = { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true };
    const insideCtx: HifiFrameContext = {
      ...(prepCtx as HifiFrameContext),
      encoder: applyEnc,
      view: { ...prepCtx.view, u: 0, h: 200 },
      sharedColorPass: roShared,
    };
    const generalCtx: HifiFrameContext = {
      ...insideCtx,
      view: { ...prepCtx.view, u: 0, h: 1000 },
    };

    // 1. Inside-air read-only-depth coalesced frame creates & caches [ro-depth] pipeline once.
    apply.encode(insideCtx);
    apply.encode(insideCtx);
    expect(beginDescs.length).toBe(0);
    expect(createdSyncDescs.length).toBe(1);
    expect(createdSyncDescs[0]?.label).toBe('atmo-hifi apply (inside-air) [ro-depth]');
    expect(createdSyncDescs[0]?.depthStencil).toEqual({
      format: 'depth32float',
      depthWriteEnabled: false,
      depthCompare: 'not-equal',
    });
    expect(createdSyncDescs[0]?.fragment?.constants).toEqual({
      HIFI_APPLY_INSIDE_AIR: 1,
      HIFI_APPLY_HW_DEPTH: 1,
    });

    // 2. General (exosphere) read-only-depth coalesced frame creates & caches general [ro-depth] pipeline.
    apply.encode(generalCtx);
    apply.encode(generalCtx);
    expect(beginDescs.length).toBe(0);
    expect(createdSyncDescs.length).toBe(2);
    expect(createdSyncDescs[1]?.label).toBe('atmo-hifi apply [ro-depth]');
    expect(createdSyncDescs[1]?.fragment?.constants).toEqual({
      HIFI_APPLY_INSIDE_AIR: 0,
      HIFI_APPLY_HW_DEPTH: 1,
    });
    expect(sharedPipelines).toEqual([
      'atmo-hifi apply (inside-air) [ro-depth]',
      'atmo-hifi apply (inside-air) [ro-depth]',
      'atmo-hifi apply [ro-depth]',
      'atmo-hifi apply [ro-depth]',
    ]);
    expect(sharedDraws).toBe(12);

    // 3. Writable depth sharedColorPass still opens a standalone depthless pass.
    apply.encode({
      ...insideCtx,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: false },
    } as HifiFrameContext);
    expect(beginDescs.length).toBe(1);
    expect(beginDescs[0]?.depthStencilAttachment).toBeUndefined();

    // 4. Closed full-air cylinder with lightKind === 3 specializes HIFI_APPLY_CYL_SOURCES &
    // HIFI_APPLY_FULL_CYL_AIR on both shared and standalone ro-depth passes (#6262).
    const fullCylRing = {
      ...ring,
      ends: 'caps' as const,
      radiusM: 8_000,
      widthM: 50_000,
      circumferenceM: 49_152,
      lightSources: [
        {
          kind: 'axial-line' as const,
          powerWPerM: 60_000_000,
          dayLengthS: 86_400,
          phase: 0,
        },
      ],
    };
    prep.setRenderFlags(new Set(['cylinder-light-sources']));
    const cylPrepCtx = { ...makeFakeFrameCtx(mock.device, fullCylRing), timeS: 43_200 };
    prep.encode(cylPrepCtx);

    const cylSharedDescsBefore = createdSyncDescs.length;
    apply.encode({
      ...(cylPrepCtx as HifiFrameContext),
      encoder: applyEnc,
      sharedColorPass: roShared,
    } as HifiFrameContext);
    expect(createdSyncDescs.length).toBe(cylSharedDescsBefore + 1);
    expect(createdSyncDescs.at(-1)?.vertex?.constants).toEqual({
      HIFI_APPLY_INSIDE_AIR: 1,
      HIFI_APPLY_FULL_CYL_AIR: 1,
    });
    expect(createdSyncDescs.at(-1)?.fragment?.constants).toEqual({
      HIFI_APPLY_INSIDE_AIR: 1,
      HIFI_APPLY_HW_DEPTH: 1,
      HIFI_APPLY_CYL_SOURCES: 1,
      HIFI_APPLY_FULL_CYL_AIR: 1,
      HIFI_APPLY_WITHIN_FROXEL: 1,
    });

    // Oversized full-air cylinder exceeding froxelMaxDistM omits HIFI_APPLY_WITHIN_FROXEL.
    const giantCylRing = {
      ...fullCylRing,
      widthM: 250_000,
    };
    const giantCtx = { ...makeFakeFrameCtx(mock.device, giantCylRing), timeS: 43_200 };
    prep.encode(giantCtx);
    apply.encode({
      ...(giantCtx as HifiFrameContext),
      encoder: applyEnc,
      sharedColorPass: roShared,
    } as HifiFrameContext);
    expect(createdSyncDescs.at(-1)?.fragment?.constants).toEqual({
      HIFI_APPLY_INSIDE_AIR: 1,
      HIFI_APPLY_HW_DEPTH: 1,
      HIFI_APPLY_CYL_SOURCES: 1,
      HIFI_APPLY_FULL_CYL_AIR: 1,
    });

    // Standalone apply without sharedColorPass attaches read-only depth for hardware Early-Z.
    const standaloneDescsBefore = beginDescs.length;
    apply.encode({
      ...(cylPrepCtx as HifiFrameContext),
      encoder: applyEnc,
    });
    expect(beginDescs.length).toBe(standaloneDescsBefore + 1);
    expect(beginDescs.at(-1)?.depthStencilAttachment).toEqual({
      view: undefined,
      depthReadOnly: true,
    });

    apply.destroy();
    prep.destroy();
  });
});
