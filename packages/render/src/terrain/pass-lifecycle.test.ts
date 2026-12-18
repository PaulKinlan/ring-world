import {
  emptyViewState,
  type FrameContext,
  NEUTRAL_SEASON_LOOK,
  type SeasonLook,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { octDecode, octEncode } from '../wgsl/octahedral.ts';
import {
  computeTileLayerMetaFlags,
  TILE_LAYER_FLAG_CANOPY,
  TILE_LAYER_FLAG_SLOPE_20,
  TILE_LAYER_FLAG_SLOPE_28,
  TILE_LAYER_FLAG_SNOW_MAT,
  TILE_LAYER_FLAG_WATER,
  TILE_LAYER_FLAG_WET,
} from './cache.ts';
import { SURFACE_INDEX } from './materials/manifest.ts';
import {
  buildTerrainShaderWgsl,
  classifyOptionBWindowTile,
  MAX_TERRAIN_DIG_CUTOUTS,
  TERRAIN_HDR_CAP,
  TERRAIN_SHADER_F16_WGSL,
  TERRAIN_SHADER_WGSL,
  type TerrainDigCutoutRect,
  TerrainPass,
  terrainBandPairCount,
} from './pass.ts';
import { selectTiles } from './select.ts';
import {
  buildM1SpecConstants,
  buildSurfFarSpecConstants,
  buildSurfSpecConstants,
} from './spec-constants.ts';
import { generateSyntheticTile } from './synthetic.ts';

function makeMockDevice(
  opts: { deferPipelines?: boolean; failBufferOnCall?: number; rejectPipeline?: boolean } = {},
) {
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

  let buffersCreated = 0;
  let buffersDestroyed = 0;
  let texturesCreated = 0;
  let texturesDestroyed = 0;
  const resolvers: Array<(p: GPURenderPipeline) => void> = [];

  const device = {
    features: new Set<string>(),
    limits: { maxTextureArrayLayers: 256 },
    queue: {
      writeBuffer() {},
      writeTexture() {},
    },
    createBuffer() {
      if (opts.failBufferOnCall === buffersCreated + 1) {
        throw new Error(`OOM on terrain buffer #${buffersCreated + 1}`);
      }
      buffersCreated++;
      let destroyed = false;
      return {
        destroy() {
          if (!destroyed) {
            destroyed = true;
            buffersDestroyed++;
          }
        },
      };
    },
    createTexture() {
      texturesCreated++;
      let destroyed = false;
      return {
        createView() {
          return {};
        },
        destroy() {
          if (!destroyed) {
            destroyed = true;
            texturesDestroyed++;
          }
        },
      };
    },
    createSampler() {
      return {};
    },
    createBindGroupLayout() {
      return {};
    },
    createBindGroup() {
      return {};
    },
    createPipelineLayout() {
      return {};
    },
    createShaderModule() {
      return {};
    },
    createRenderPipelineAsync(desc?: { label?: string }) {
      if (opts.rejectPipeline) {
        return Promise.reject(new Error('OOM on terrain pipeline'));
      }
      const pipeline = { label: desc?.label ?? 'unknown' } as unknown as GPURenderPipeline;
      if (!opts.deferPipelines) {
        return Promise.resolve(pipeline);
      }
      return new Promise<GPURenderPipeline>((resolve) => {
        resolvers.push(resolve);
      });
    },
  } as unknown as GPUDevice;

  return {
    device,
    stats: () => ({ buffersCreated, buffersDestroyed, texturesCreated, texturesDestroyed }),
    flushPipelines() {
      for (const r of resolvers.splice(0)) r({} as GPURenderPipeline);
    },
  };
}

describe('TerrainPass GPU lifecycle and init fencing (#710)', () => {
  it('destroys prior GPU resources on re-init and releases everything on destroy()', async () => {
    const mock = makeMockDevice();
    const ring = debugRing();
    const pass = new TerrainPass({
      cacheConfig: { capacity: Number.NaN, uploadBytesPerFrame: Number.NaN },
    });

    await pass.init(mock.device, ring);
    const afterFirst = mock.stats();
    expect(afterFirst.buffersCreated).toBeGreaterThan(0);
    expect(afterFirst.texturesCreated).toBeGreaterThan(0);
    expect(pass.terrainTileSource).not.toBeNull();
    expect(pass.terrainTileSource?.capacity).toBeGreaterThan(0);

    // Re-init must destroy every buffer and texture from the first init before reallocating.
    await pass.init(mock.device, ring);
    const afterSecond = mock.stats();
    expect(afterSecond.buffersDestroyed).toBeGreaterThanOrEqual(afterFirst.buffersCreated - 1);
    expect(afterSecond.texturesDestroyed).toBeGreaterThanOrEqual(afterFirst.texturesCreated - 1);

    pass.destroy();
    const afterDestroy = mock.stats();
    expect(pass.terrainTileSource).toBeNull();
    expect(afterDestroy.buffersDestroyed).toBe(afterDestroy.buffersCreated);
    expect(afterDestroy.texturesDestroyed).toBe(afterDestroy.texturesCreated);
  });

  it('fences async createRenderPipelineAsync when destroy() races mid-init', async () => {
    const mock = makeMockDevice({ deferPipelines: true });
    const ring = debugRing();
    const pass = new TerrainPass();

    const initPromise = pass.init(mock.device, ring);
    pass.destroy();
    mock.flushPipelines();
    await initPromise;

    const s = mock.stats();
    expect(pass.terrainTileSource).toBeNull();
    expect(s.buffersDestroyed).toBe(s.buffersCreated);
    expect(s.texturesDestroyed).toBe(s.texturesCreated);
  });

  it('destroys partial GPU resources on init() OOM (sync buffer throw and async pipeline rejection) and guards non-finite inputs (#977)', async () => {
    const ring = debugRing();

    // 1. Sync OOM on 4th buffer destroys GpuTileCache textures and earlier buffers.
    const oomBufMock = makeMockDevice({ failBufferOnCall: 4 });
    const pass1 = new TerrainPass();
    await expect(pass1.init(oomBufMock.device, ring)).rejects.toThrow('OOM on terrain buffer #4');
    const s1 = oomBufMock.stats();
    expect(s1.buffersCreated).toBe(3);
    expect(s1.buffersDestroyed).toBe(s1.buffersCreated);
    expect(s1.texturesCreated).toBeGreaterThan(0);
    expect(s1.texturesDestroyed).toBe(s1.texturesCreated);
    expect(pass1.terrainTileSource).toBeNull();

    // 2. Async pipeline rejection destroys every buffer and texture created prior to await.
    const oomPipeMock = makeMockDevice({ rejectPipeline: true });
    const pass2 = new TerrainPass();
    await expect(pass2.init(oomPipeMock.device, ring)).rejects.toThrow('OOM on terrain pipeline');
    const s2 = oomPipeMock.stats();
    expect(s2.buffersCreated).toBeGreaterThan(0);
    expect(s2.buffersDestroyed).toBe(s2.buffersCreated);
    expect(s2.texturesCreated).toBeGreaterThan(0);
    expect(s2.texturesDestroyed).toBe(s2.texturesCreated);
    expect(pass2.terrainTileSource).toBeNull();

    // 3. Non-finite ring/origin/view inputs skip cleanly without opening a render pass.
    const okMock = makeMockDevice();
    const pass3 = new TerrainPass();
    await pass3.init(okMock.device, ring);
    let renderPasses = 0;
    const baseCtx = {
      device: okMock.device,
      encoder: {
        beginRenderPass() {
          renderPasses++;
          return {
            setPipeline() {},
            setBindGroup() {},
            setVertexBuffer() {},
            setIndexBuffer() {},
            drawIndexed() {},
            end() {},
          };
        },
      },
      colorView: {},
      depthView: {},
      frameUniforms: {},
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 0,
      quality: 'low',
      width: 640,
      height: 360,
    } as unknown as FrameContext;

    pass3.encode({ ...baseCtx, origin: { absS: Number.NaN, u: 0, h: 0 } });
    pass3.encode({ ...baseCtx, view: { ...emptyViewState(), h: Number.POSITIVE_INFINITY } });
    pass3.encode({ ...baseCtx, ring: { ...ring, circumferenceM: 0 } });
    expect(renderPasses).toBe(0);
    pass3.destroy();
  });

  it('composes vsPrepass with hoisted prevClip, smooth far coastline contours, and distance-gated ambient/shadow hooks (#1055)', () => {
    const wgsl = buildTerrainShaderWgsl();
    expect(wgsl).toContain('fn vsPrepass(');
    expect(wgsl).toContain('out.prevClip = frame.prevViewProj * vec4<f32>(base.camRelPos, 1.0);');
    expect(wgsl).toContain('rawSignedFw = max(fwidth(in.waterState.z), 0.04);');
    expect(wgsl).toContain(
      'farContourBlend = max(smoothstep(1800.0, 3500.0, distM), terrain.ocean.y);',
    );
    expect(wgsl).toContain('if (distM < 240.0)');
    expect(wgsl).toContain('if (ndotl > 0.0 && sunVis > 1e-5)');
  });

  it('clears reusable color and depth attachment views in finally across normal exit, draw throw, and beginRenderPass throw (#1469)', async () => {
    const mock = makeMockDevice();
    const ring = debugRing();
    const pass = new TerrainPass({ ringKey: 'debug', surfaceAutoStream: false });
    await pass.init(mock.device, ring);

    // Seed resident tiles directly in front of the camera so TerrainPass.encode() opens its render pass.
    for (let ts = 0; ts < 2; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        expect(pass.preloadTile(generateSyntheticTile(ring, 'debug', { level: 0, ts, tu }))).toBe(
          true,
        );
      }
    }

    const capturedDescs: GPURenderPassDescriptor[] = [];
    let ends = 0;
    let throwInBegin = false;
    let throwInDraw = false;
    const makeCtx = (prepassRan: boolean): FrameContext =>
      ({
        device: mock.device,
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            capturedDescs.push(desc);
            if (throwInBegin) throw new Error('simulated beginRenderPass throw');
            return {
              setPipeline() {},
              setBindGroup() {},
              setVertexBuffer() {},
              setIndexBuffer() {},
              drawIndexed() {
                if (throwInDraw) throw new Error('simulated terrain draw throw');
              },
              end() {
                ends++;
              },
            };
          },
          copyTextureToTexture() {},
        },
        colorView: { tag: 'color' },
        depthView: { tag: 'depth' },
        frameUniforms: {},
        view: { ...emptyViewState(), ts0: 0, s: 8, u: 8, h: 12, yaw: 0, pitch: -0.5, fovRad: 1.2 },
        origin: { absS: 8, u: 8, h: 12 },
        ring,
        timeS: 1,
        quality: 'low',
        width: 1280,
        height: 720,
        prepassRan,
      }) as unknown as FrameContext;

    const assertViewsCleared = (desc: GPURenderPassDescriptor | undefined) => {
      expect(desc).toBeDefined();
      const colorAtt = Array.from(desc?.colorAttachments ?? [])[0];
      expect(colorAtt?.view).toBeUndefined();
      expect(desc?.depthStencilAttachment?.view).toBeUndefined();
    };

    // 1. Normal writable-depth pass clears color + depth views.
    pass.encode(makeCtx(false));
    expect(capturedDescs).toHaveLength(1);
    expect(ends).toBe(1);
    assertViewsCleared(capturedDescs[0]);

    // 2. Equal-depth (prepassRan: true) pass clears color + depthReadOnly views even when drawIndexed throws.
    throwInDraw = true;
    expect(() => pass.encode(makeCtx(true))).toThrow(/simulated terrain draw throw/);
    expect(capturedDescs).toHaveLength(2);
    expect(ends).toBe(2);
    assertViewsCleared(capturedDescs[1]);

    // 3. Throwing inside beginRenderPass still clears both attachment views without calling end().
    throwInDraw = false;
    throwInBegin = true;
    expect(() => pass.encode(makeCtx(false))).toThrow(/simulated beginRenderPass throw/);
    expect(capturedDescs).toHaveLength(3);
    expect(ends).toBe(2);
    assertViewsCleared(capturedDescs[2]);

    pass.destroy();
  });

  it('routes near (<226m) vs far (>=226m) prepass tiles cleanly across terrain.prepass and terrain.prepass.far while preserving unified terrain.equal draws (#1632)', async () => {
    const mock = makeMockDevice();
    const ring = debugRing();
    const pass = new TerrainPass({
      ringKey: 'debug',
      initialQuality: 'high',
      frustumCull: false,
      surfaceAutoStream: false,
    });
    await pass.init(mock.device, ring);

    // Seed near level-0 tiles (ts=0,1 at 0..128 m), far fine level-2/3 tiles (level < 4 uses the
    // 65x65 fine mesh on high quality), and coarse level-6 tiles (>= 4 switches to coarse 33x33).
    for (const ts of [0, 1, 4, 5]) {
      expect(pass.preloadTile(generateSyntheticTile(ring, 'debug', { level: 0, ts, tu: 0 }))).toBe(
        true,
      );
    }
    for (const level of [1, 2, 3]) {
      expect(pass.preloadTile(generateSyntheticTile(ring, 'debug', { level, ts: 1, tu: 0 }))).toBe(
        true,
      );
      expect(pass.preloadTile(generateSyntheticTile(ring, 'debug', { level, ts: 2, tu: 0 }))).toBe(
        true,
      );
    }
    expect(pass.preloadTile(generateSyntheticTile(ring, 'debug', { level: 6, ts: 1, tu: 0 }))).toBe(
      true,
    );

    const drawLog: Array<{
      pipeline: string;
      indexCount: number;
      instanceCount: number;
      firstInstance: number;
    }> = [];
    let currentPipeline = '';
    const prepassEncoder = {
      setPipeline(p: GPURenderPipeline) {
        currentPipeline = (p as unknown as { label: string }).label;
      },
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed(
        indexCount: number,
        instanceCount = 1,
        _firstIndex = 0,
        _baseVertex = 0,
        firstInstance = 0,
      ) {
        drawLog.push({ pipeline: currentPipeline, indexCount, instanceCount, firstInstance });
      },
      end() {},
    } as unknown as GPURenderPassEncoder;

    const frameCtx = {
      device: mock.device,
      encoder: {
        beginRenderPass() {
          return prepassEncoder;
        },
        copyTextureToTexture() {},
      },
      colorView: { tag: 'color' },
      depthView: { tag: 'depth' },
      frameUniforms: {},
      view: { ...emptyViewState(), ts0: 0, s: 16, u: 16, h: 12, yaw: 0, pitch: -0.2, fovRad: 1.2 },
      origin: { absS: 16, u: 16, h: 12 },
      ring,
      timeS: 1,
      quality: 'high',
      width: 1920,
      height: 1080,
      frameSeq: 42,
      prepassRan: true,
    } as unknown as FrameContext;

    // First prepass triggers lazy baseline compilation; wait for settlement before asserting draws (#6555).
    pass.prepass(frameCtx, prepassEncoder);
    await pass.waitForPendingPipelines();
    drawLog.length = 0;
    pass.prepass(frameCtx, prepassEncoder);
    const prepassDraws = [...drawLog];
    expect(prepassDraws.some((d) => d.pipeline === 'terrain.prepass')).toBe(true);
    expect(prepassDraws.some((d) => d.pipeline === 'terrain.prepass.far')).toBe(true);
    // Every fine near tile runs before far fine tiles (`firstInstance` strictly contiguous).
    const nearFine = prepassDraws.find(
      (d) => d.pipeline === 'terrain.prepass' && d.indexCount > 10_000,
    );
    const farFine = prepassDraws.find(
      (d) => d.pipeline === 'terrain.prepass.far' && d.indexCount > 10_000,
    );
    expect(nearFine).toBeDefined();
    expect(farFine).toBeDefined();
    expect(farFine?.firstInstance).toBe(nearFine?.instanceCount);

    drawLog.length = 0;
    pass.encode(frameCtx);
    expect(drawLog.every((d) => d.pipeline === 'terrain.equal')).toBe(true);

    const wgsl = buildTerrainShaderWgsl();
    expect(wgsl).toContain('fn vsPrepassFar(');
    expect(wgsl).toContain('fn fsPrepassFar(');
    expect(wgsl).toContain('if (dist2 >= 225.0 * 225.0)');

    pass.destroy();
  });

  it('specializes terrain.equal vs terrain.surfaces.equal across setSurfacesEnabled and preserves WGSL fast-path gates (#794)', async () => {
    const drawLog: string[] = [];
    const ring = debugRing();
    const pipeDevice = {
      ...makeMockDevice().device,
      createShaderModule: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createSampler: () => ({}),
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      queue: { writeBuffer() {}, writeTexture() {} },
      limits: { maxTextureArrayLayers: 256 },
      createRenderPipelineAsync: (desc: { label?: string }) =>
        Promise.resolve({ label: desc.label ?? 'unknown' } as unknown as GPURenderPipeline),
    } as unknown as GPUDevice;

    const pass = new TerrainPass({
      initialQuality: 'high',
      detail: true,
      surfaces: false,
      ringKey: 'debug',
    });
    await pass.init(pipeDevice, ring);
    for (const ts of [0, 1]) {
      expect(pass.preloadTile(generateSyntheticTile(ring, 'debug', { level: 0, ts, tu: 0 }))).toBe(
        true,
      );
    }

    const recorder = {
      beginRenderPass() {
        return {
          setPipeline(p: unknown) {
            drawLog.push((p as { label: string }).label);
          },
          setBindGroup() {},
          setVertexBuffer() {},
          setIndexBuffer() {},
          drawIndexed() {},
          end() {},
        };
      },
    } as unknown as GPUCommandEncoder;

    const makeCtx = (prepassRan: boolean, frameSeq: number): FrameContext =>
      ({
        device: pipeDevice,
        encoder: recorder,
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: {
          ...emptyViewState(),
          ts0: 0,
          s: 16,
          u: 16,
          h: 12,
          yaw: 0,
          pitch: -0.3,
          fovRad: 1.2,
        },
        origin: { absS: 16, u: 16, h: 12 },
        ring,
        timeS: 1,
        quality: 'high',
        width: 1920,
        height: 1080,
        frameSeq,
        prepassRan,
      }) as unknown as FrameContext;

    pass.encode(makeCtx(false, 1));
    expect(drawLog.at(-1)).toBe('terrain');
    pass.encode(makeCtx(true, 2));
    await pass.waitForPendingPipelines();
    pass.encode(makeCtx(true, 3));
    expect(drawLog.at(-1)).toBe('terrain.equal');

    pass.setSurfacesEnabled(true);
    await pass.waitForPendingPipelines();
    pass.encode(makeCtx(false, 4));
    expect(drawLog.at(-1)).toBe('terrain.surfaces');
    pass.encode(makeCtx(true, 5));
    expect(drawLog.at(-1)).toBe('terrain.surfaces.equal');

    pass.setSurfacesEnabled(false);
    pass.encode(makeCtx(true, 6));
    expect(drawLog.at(-1)).toBe('terrain.equal');

    const wgsl = buildTerrainShaderWgsl();
    expect(wgsl).toContain('fn fsM1(');
    const fsM1Body = wgsl.slice(wgsl.indexOf('fn fsM1('), wgsl.indexOf('struct PrepassVOut'));
    expect(fsM1Body).not.toContain('evaluateTerrainSurfaceGrad(');
    expect(wgsl).toContain('if (TER_HAS_WATER && shoreWater >= 0.9999 && suppressFrac <= 0.0)');
    expect(wgsl).toContain('if (shoreWater < 0.999 && ndoth > 1e-4)');
    expect(wgsl).toContain('if (surfaceMat.flags.x > 0.0 && shoreWater <= 0.5)');
    expect(wgsl).toContain('if (!TER_HAS_WET || heightAboveWaterM >= 12.0 || localNz <= 0.65)');
    expect(wgsl).toContain('fn surfaceSamplePlanarTap(');
    expect(wgsl).toContain(
      'if (materialId != 4u && heightM <= effSnowLineM - 90.0 && lyingSnow <= 0.0)',
    );
    expect(wgsl).toContain('if (rockExposure > 0.001)');
    expect(wgsl).toContain('if (d > 70.0 && d < 24000.0)');
    expect(wgsl).toContain('fn applyFarForestCanopy(');
    expect(wgsl).toContain('fn applyCliffGeology(');
    expect(wgsl).toContain('fn applyTalusScreeTransition(');
    expect(wgsl).toContain('fn applyAlpineSnowSastrugi(');

    pass.destroy();
  });

  it('routes >=530 m tiles cleanly to terrain.surfaces.far(.equal) without @group(3) texture fetches or ambientAt', async () => {
    const mock = makeMockDevice();
    const ring = debugRing();
    const pass = new TerrainPass({
      ringKey: 'debug',
      initialQuality: 'high',
      surfaces: true,
      frustumCull: false,
      surfaceAutoStream: false,
    });
    await pass.init(mock.device, ring);

    // Seed near (<226 m: ts=0), mid (226..530 m: ts=4 -> 256..320 m), and far (>=530 m: level-6 coarse).
    for (const ts of [0, 4]) {
      expect(pass.preloadTile(generateSyntheticTile(ring, 'debug', { level: 0, ts, tu: 0 }))).toBe(
        true,
      );
    }
    expect(pass.preloadTile(generateSyntheticTile(ring, 'debug', { level: 6, ts: 1, tu: 0 }))).toBe(
      true,
    );

    const drawLog: Array<{ pipeline: string; firstInstance: number; instanceCount: number }> = [];
    let currentPipeline = '';
    const enc = {
      setPipeline(p: GPURenderPipeline) {
        currentPipeline = (p as unknown as { label: string }).label;
      },
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed(_ic: number, instanceCount = 1, _fi = 0, _bv = 0, firstInstance = 0) {
        drawLog.push({ pipeline: currentPipeline, firstInstance, instanceCount });
      },
      end() {},
    } as unknown as GPURenderPassEncoder;

    const frameCtx = {
      device: mock.device,
      encoder: {
        beginRenderPass() {
          return enc;
        },
        copyTextureToTexture() {},
      },
      colorView: { tag: 'color' },
      depthView: { tag: 'depth' },
      frameUniforms: {},
      view: { ...emptyViewState(), ts0: 0, s: 16, u: 16, h: 12, yaw: 0, pitch: -0.2, fovRad: 1.2 },
      origin: { absS: 16, u: 16, h: 12 },
      ring,
      timeS: 1,
      quality: 'high',
      width: 1920,
      height: 1080,
      frameSeq: 7,
      prepassRan: true,
    } as unknown as FrameContext;

    pass.prepass(frameCtx, enc);
    await pass.waitForPendingPipelines();
    drawLog.length = 0;
    pass.prepass(frameCtx, enc);
    expect(drawLog.some((d) => d.pipeline === 'terrain.prepass')).toBe(true);
    expect(drawLog.some((d) => d.pipeline === 'terrain.prepass.far')).toBe(true);

    drawLog.length = 0;
    pass.encode(frameCtx);
    expect(drawLog.some((d) => d.pipeline === 'terrain.surfaces.equal')).toBe(true);
    expect(drawLog.some((d) => d.pipeline === 'terrain.surfaces.far.equal')).toBe(true);

    const wgsl = buildTerrainShaderWgsl();
    expect(wgsl).toContain('fn evaluateTerrainSurfaceFar(');
    expect(wgsl).toContain('if (dxSq > FOOTPRINT_MIN_SQ)');
    expect(wgsl).toContain('if (dySq > FOOTPRINT_MIN_SQ)');
    const fsStart = wgsl.indexOf('fn fs(');
    const fsM1Start = wgsl.indexOf('fn fsM1(');
    const fsBody = wgsl.slice(fsStart, fsM1Start);
    expect(fsBody).toContain('let detailQuality = 0.0;');

    const farStart = wgsl.indexOf('fn fsSurfacesFar(');
    const prepassStart = wgsl.indexOf('struct PrepassVOut');
    const farBody = wgsl.slice(farStart, prepassStart);
    expect(farBody).toContain('evaluateTerrainSurfaceFar(');
    expect(farBody).toContain('let detailQuality = 0.0;');
    expect(farBody).not.toContain('evaluateTerrainSurfaceGrad(');
    expect(farBody).not.toContain('ambientAt(');
    expect(farBody).not.toContain('dpdx(surfDetailPos)');
    // Far-terrain evaluator reuses cached massif noise in canopy and skips gMid gradients past 6 km (#4722).
    const evalFarStart = wgsl.indexOf('fn evaluateTerrainSurfaceFar(');
    const evalFarBody = wgsl.slice(evalFarStart, farStart);
    expect(evalFarBody).toContain('applyFarForestCanopyCore(');
    expect(evalFarBody).toContain('if (midGradFade > 0.001)');

    pass.destroy();
  });

  it('builds pure f32 or shader-f16 WGSL with pipeline overrides and unified dominant triplanar (#2521)', () => {
    const wgsl32 = buildTerrainShaderWgsl(false);
    expect(wgsl32.startsWith('enable f16;')).toBe(false);
    expect(wgsl32).toContain('alias sm_f = f32;');
    expect(wgsl32).toContain('alias tf = f32;');
    expect(wgsl32).toContain('override TER_HAS_AO: bool = true;');
    expect(wgsl32).toContain('override TER_HAS_DETAIL: bool = true;');
    expect(wgsl32).toContain('override TER_HAS_SUPPRESS: bool = true;');
    expect(wgsl32).toContain('override TER_HAS_STRATA: bool = true;');
    expect(wgsl32).toContain('override TER_HAS_CANOPY: bool = true;');
    expect(wgsl32).toContain('override TER_HAS_SNOW: bool = true;');
    expect(wgsl32).toContain('override TER_SURFACES_ACTIVE: bool = true;');
    expect(wgsl32).toContain('var domSlot: u32 = 4u;');
    expect(wgsl32).toContain('fn surfaceNoiseGradH(');
    expect(wgsl32).toContain('fn surfaceNoiseValH(');
    expect(wgsl32).toContain('cavityAo: f32,');
    expect(wgsl32).toContain('let specOcc = mix(tf(1.0), occ, tf(0.75));');
    expect(wgsl32).toContain('let diffOcc = mix(tf(1.0), cavityAo, tf(0.25));');
    expect(wgsl32).toContain(
      'let fresnelL = tf(0.04) + (f90L - tf(0.04)) * (omvh2 * omvh2 * omvh);',
    );
    expect(wgsl32).toContain(
      'let ctTerm = min((a2 * 0.318309886) / (denom * denom * 4.0 * visDenom)',
    );
    expect(wgsl32).toContain('if (shoreWater < 0.999 && roughness < tf(0.45)');

    const wgsl16 = buildTerrainShaderWgsl(true);
    expect(wgsl16.startsWith('enable f16;\n')).toBe(true);
    expect(wgsl16).toContain('alias sm_f = f16;');
    expect(wgsl16).toContain('alias sm_v3 = vec3<f16>;');
    expect(wgsl16).toContain('alias tf = f16;');
    expect(wgsl16).toContain('alias tv3 = vec3<f16>;');
    expect(wgsl16).not.toContain('alias sm_f = f32;');
    expect(wgsl16).not.toContain('alias tf = f32;');
    expect(wgsl16).toContain(
      'let fresnelL = tf(0.04) + (f90L - tf(0.04)) * (omvh2 * omvh2 * omvh);',
    );
    expect(wgsl16).toContain('let specOcc = mix(tf(1.0), occ, tf(0.75));');
  });

  it('gates shader-f16 on adapter feature and lazily specializes pipelines with zero duplicate compiles or stale post-destroy writes (#2521)', async () => {
    const ring = debugRing();
    let capturedCode = '';
    const specCalls: Array<{
      label?: string;
      constants?: Record<string, number>;
      entryPoint?: string;
    }> = [];
    const deferredResolvers: Array<(p: GPURenderPipeline) => void> = [];
    let deferNext = false;

    const makeFeaturedDevice = (hasF16: boolean): GPUDevice =>
      ({
        features: new Set<string>(hasF16 ? ['shader-f16'] : []),
        createShaderModule: (desc: { code: string }) => {
          capturedCode = desc.code;
          return {};
        },
        createPipelineLayout: () => ({}),
        createBindGroupLayout: () => ({}),
        createBindGroup: () => ({}),
        createSampler: () => ({}),
        createBuffer: () => ({ destroy() {} }),
        createTexture: () => ({ createView: () => ({}), destroy() {} }),
        queue: { writeBuffer() {}, writeTexture() {} },
        limits: { maxTextureArrayLayers: 256 },
        createRenderPipelineAsync: (desc: {
          label?: string;
          fragment?: { entryPoint?: string; constants?: Record<string, number> };
        }) => {
          if (desc.fragment?.constants) {
            specCalls.push({
              label: desc.label,
              entryPoint: desc.fragment.entryPoint,
              constants: desc.fragment.constants,
            });
          }
          const pipe = {
            label: desc.label ?? 'unknown',
            spec: desc.fragment?.constants,
          } as unknown as GPURenderPipeline;
          if (deferNext) {
            return new Promise<GPURenderPipeline>((resolve) => {
              deferredResolvers.push(() => resolve(pipe));
            });
          }
          return Promise.resolve(pipe);
        },
      }) as unknown as GPUDevice;

    const passNoF16 = new TerrainPass({ ringKey: 'debug', detail: false, surfaces: false });
    await passNoF16.init(makeFeaturedDevice(false), ring);
    expect(passNoF16.shaderF16Enabled).toBe(false);
    expect(capturedCode.startsWith('enable f16;')).toBe(false);
    passNoF16.destroy();

    const pass = new TerrainPass({
      ringKey: 'debug',
      initialQuality: 'high',
      detail: false,
      surfaces: true,
      suppressFlatWaterBeforeM: 0,
      frustumCull: false,
      surfaceAutoStream: false,
    });
    await pass.init(makeFeaturedDevice(true), ring);
    expect(pass.shaderF16Enabled).toBe(true);
    expect(capturedCode.startsWith('enable f16;\n')).toBe(true);

    for (const ts of [0, 1]) {
      expect(pass.preloadTile(generateSyntheticTile(ring, 'debug', { level: 0, ts, tu: 0 }))).toBe(
        true,
      );
    }

    const usedSpecs: Array<Record<string, number> | undefined> = [];
    const enc = {
      setPipeline(p: GPURenderPipeline) {
        usedSpecs.push((p as unknown as { spec?: Record<string, number> }).spec);
      },
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed() {},
      end() {},
    } as unknown as GPURenderPassEncoder;
    const frameCtx = (seq: number): FrameContext =>
      ({
        encoder: {
          beginRenderPass() {
            return enc;
          },
          copyTextureToTexture() {},
        },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: {
          ...emptyViewState(),
          ts0: 0,
          s: 16,
          u: 16,
          h: 12,
          yaw: 0,
          pitch: -0.2,
          fovRad: 1.2,
        },
        origin: { absS: 16, u: 16, h: 12 },
        ring,
        timeS: 1,
        quality: 'high',
        width: 1920,
        height: 1080,
        frameSeq: seq,
        prepassRan: true,
      }) as unknown as FrameContext;

    // Warm up lazy baseline prepass/equal/surface pipelines first so Frame 1 tests the specialized color compile (#6555).
    pass.prepass(frameCtx(0), enc);
    await pass.waitForPendingPipelines();
    specCalls.length = 0;
    usedSpecs.length = 0;

    // Frame 1 triggers lazy specialized compilation for the active bucket (gtaoStrength = 0 -> TER_HAS_AO: 0, TER_HAS_SUPPRESS: 0).
    pass.encode(frameCtx(1));
    expect(specCalls.length).toBe(1);
    expect(specCalls[0]?.entryPoint).toBe('fs');
    expect(specCalls[0]?.constants).toMatchObject({
      TER_HAS_AO: 0,
      TER_HAS_DETAIL: 0,
      TER_HAS_SUPPRESS: 0,
      TER_HAS_STRATA: 1,
      TER_HAS_CANOPY: 1,
      TER_HAS_FINE: 1,
      TER_MAX_2_LAYERS: 1,
      TER_HAS_WINDOW_CUTOUT: 0,
      TER_HAS_NORMAL_ROUGHNESS: 0,
      TER_SURFACES_ACTIVE: 1,
    });
    await Promise.resolve();

    // Frame 2 picks up the cached specialized pipeline with 0 additional createRenderPipelineAsync calls.
    usedSpecs.length = 0;
    pass.encode(frameCtx(2));
    expect(specCalls.length).toBe(1);
    expect(usedSpecs[0]).toEqual(specCalls[0]?.constants);

    // Prepass ALWAYS compiles macro-only shading (even with surfaces enabled, #4722); with no window,
    // dig, or rim-edge features it uses the lean entry point, which reads no fragment overrides (#5834).
    // Stale resolutions stay fenced across destroy().
    deferNext = true;
    pass.prepass(frameCtx(3), enc);
    expect(specCalls.length).toBe(2);
    expect(specCalls[1]?.entryPoint).toBe('fsPrepassLean');
    expect(specCalls[1]?.constants).toEqual({});
    expect(pass.pendingSpecializedPipelineCount).toBe(1);

    // waitForPendingPipelines() stays pending while compilation is in flight and resolves immediately on destroy() (#3014).
    let settled = false;
    const waitPromise = pass.waitForPendingPipelines().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    pass.destroy();
    await waitPromise;
    expect(settled).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    for (const r of deferredResolvers.splice(0)) {
      r({} as GPURenderPipeline);
    }
    await Promise.resolve();
    expect(pass.shaderF16Enabled).toBe(false);
  });

  it('awaits in-flight specialized f16 pipeline compilation deterministically via waitForPendingPipelines (#3014)', async () => {
    const ring = debugRing();
    let deferSpec = false;
    const resolvers: Array<() => void> = [];
    const device = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createSampler: () => ({}),
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      queue: { writeBuffer() {}, writeTexture() {} },
      limits: { maxTextureArrayLayers: 256 },
      createRenderPipelineAsync(desc: GPURenderPipelineDescriptor) {
        const pipe = {
          label: desc.label,
          spec: desc.fragment?.constants,
        } as unknown as GPURenderPipeline;
        if (deferSpec) {
          return new Promise<GPURenderPipeline>((resolve) => {
            resolvers.push(() => resolve(pipe));
          });
        }
        return Promise.resolve(pipe);
      },
    } as unknown as GPUDevice;

    const pass = new TerrainPass({
      ringKey: 'debug',
      initialQuality: 'low',
      detail: false,
      surfaces: false,
      suppressFlatWaterBeforeM: 0,
      frustumCull: false,
      surfaceAutoStream: false,
    });
    await pass.init(device, ring);
    expect(pass.preloadTile(generateSyntheticTile(ring, 'debug', { level: 0, ts: 0, tu: 0 }))).toBe(
      true,
    );

    const usedSpecs: Array<Record<string, number> | undefined> = [];
    const enc = {
      setPipeline(p: GPURenderPipeline) {
        usedSpecs.push((p as unknown as { spec?: Record<string, number> }).spec);
      },
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed() {},
      end() {},
    } as unknown as GPURenderPassEncoder;
    const makeCtx = (seq: number): FrameContext =>
      ({
        encoder: {
          beginRenderPass() {
            return enc;
          },
          copyTextureToTexture() {},
        },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: {
          ...emptyViewState(),
          ts0: 0,
          s: 16,
          u: 16,
          h: 12,
          yaw: 0,
          pitch: -0.2,
          fovRad: 1.2,
        },
        origin: { absS: 16, u: 16, h: 12 },
        ring,
        timeS: 1,
        quality: 'low',
        width: 128,
        height: 72,
        frameSeq: seq,
        prepassRan: false,
      }) as unknown as FrameContext;

    deferSpec = true;
    pass.encode(makeCtx(1));
    expect(usedSpecs[0]).toBeUndefined(); // frame 1 uses unspecialized fallback while async compile runs
    expect(pass.pendingSpecializedPipelineCount).toBe(1);

    let done = false;
    const settled = pass.waitForPendingPipelines().then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);

    for (const r of resolvers.splice(0)) r();
    await settled;
    expect(done).toBe(true);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    usedSpecs.length = 0;
    pass.encode(makeCtx(2));
    expect(usedSpecs[0]).toBeDefined(); // frame 2 renders deterministically through compiled specialized pipeline
    pass.destroy();
  });

  it('computes conservative tile specialization metadata and exact Chebyshev strata trig (#2521)', () => {
    const snowMask = new Uint8Array(256);
    snowMask[4] = 1;

    const flatHeights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(25);
    const flatMats = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2);
    const flatFlags = computeTileLayerMetaFlags(
      {
        key: { level: 0, ts: 0, tu: 0 },
        ringKey: 'debug',
        heights: flatHeights,
        material: flatMats,
        minH: 25,
        maxH: 25,
      },
      0,
      snowMask,
    );
    expect(flatFlags & TILE_LAYER_FLAG_SLOPE_20).toBe(0);
    expect(flatFlags & TILE_LAYER_FLAG_SLOPE_28).toBe(0);
    expect(flatFlags & TILE_LAYER_FLAG_WET).toBe(0);
    expect(flatFlags & TILE_LAYER_FLAG_WATER).toBe(0);
    expect(flatFlags & TILE_LAYER_FLAG_SNOW_MAT).toBe(0);
    expect(flatFlags & TILE_LAYER_FLAG_CANOPY).toBe(TILE_LAYER_FLAG_CANOPY);

    // Steep coastal tile containing snow & water texels sets all conservative flags.
    const steepHeights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    for (let y = 0; y < TILE_HEIGHT_SAMPLES; y++) {
      for (let x = 0; x < TILE_HEIGHT_SAMPLES; x++) {
        steepHeights[y * TILE_HEIGHT_SAMPLES + x] = x * 1.1; // dz/dx = 1.1 -> slope > 0.28
      }
    }
    const coastalMats = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2);
    coastalMats[10] = 0;
    coastalMats[20] = 4;
    const steepFlags = computeTileLayerMetaFlags(
      {
        key: { level: 0, ts: 0, tu: 0 },
        ringKey: 'debug',
        heights: steepHeights,
        material: coastalMats,
        minH: -1,
        maxH: 72,
      },
      0,
      snowMask,
    );
    expect(steepFlags & TILE_LAYER_FLAG_SLOPE_20).toBe(TILE_LAYER_FLAG_SLOPE_20);
    expect(steepFlags & TILE_LAYER_FLAG_SLOPE_28).toBe(TILE_LAYER_FLAG_SLOPE_28);
    expect(steepFlags & TILE_LAYER_FLAG_WET).toBe(TILE_LAYER_FLAG_WET);
    expect(steepFlags & TILE_LAYER_FLAG_WATER).toBe(TILE_LAYER_FLAG_WATER);
    expect(steepFlags & TILE_LAYER_FLAG_SNOW_MAT).toBe(TILE_LAYER_FLAG_SNOW_MAT);

    // Chebyshev angle-addition strata trig accuracy (< 1e-12 vs Math.sin).
    const COS_115 = 0.4084874408841574;
    const SIN_115 = 0.912763940260521;
    const COS_230 = -0.6662760212798241;
    const SIN_230 = 0.7457052121767203;
    for (const raw of [-12.34, 0.17, 4.83, 19.71]) {
      const reduced = ((raw % 1) + 1) % 1;
      const p = (reduced > 0.5 ? reduced - 1 : reduced) * Math.PI * 2;
      const s1 = Math.sin(p);
      const c1 = Math.cos(p);
      const s2 = 2 * s1 * c1;
      const c2 = c1 * c1 - s1 * s1;
      const s4 = 2 * s2 * c2;
      const c4 = c2 * c2 - s2 * s2;
      const s8 = 2 * s4 * c4;
      const c8 = c4 * c4 - s4 * s4;
      const s9 = s8 * c1 + c8 * s1;
      const c9 = c8 * c1 - s8 * s1;
      expect(Math.abs(s1 - Math.sin(raw * Math.PI * 2))).toBeLessThan(1e-12);
      expect(
        Math.abs(s4 * COS_115 + c4 * SIN_115 - Math.sin(raw * 4 * Math.PI * 2 + 1.15)),
      ).toBeLessThan(1e-12);
      expect(
        Math.abs(s9 * COS_230 + c9 * SIN_230 - Math.sin(raw * 9 * Math.PI * 2 + 2.3)),
      ).toBeLessThan(1e-12);
    }
  });

  it('specializes mid tiles with TER_HAS_FINE=0 and gates TER_HAS_WINDOW_CUTOUT on Option B rings (#2521)', async () => {
    const g = globalThis as Record<string, unknown>;
    g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    const specCalls: Array<{ entryPoint?: string; constants?: Record<string, number> }> = [];
    const device = {
      features: new Set(['shader-f16']),
      limits: { maxTextureArrayLayers: 256 },
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipelineAsync: (desc: {
        fragment?: { entryPoint?: string; constants?: Record<string, number> };
      }) => {
        if (desc.fragment?.constants) {
          specCalls.push({
            entryPoint: desc.fragment.entryPoint,
            constants: desc.fragment.constants,
          });
        }
        return Promise.resolve({} as GPURenderPipeline);
      },
      queue: { writeBuffer() {}, writeTexture() {} },
    } as unknown as GPUDevice;

    const optionBRing = {
      ...debugRing(),
      circumferenceM: 4096,
      radiusM: 4096 / (2 * Math.PI),
      ends: 'caps' as const,
      bands: 6,
    };
    const pass = new TerrainPass({
      ringKey: 'oneill-b',
      initialQuality: 'high',
      detail: false,
      surfaces: true,
      frustumCull: true,
      surfaceAutoStream: false,
    });
    await pass.init(device, optionBRing);
    const cam = { ts0: 7, s: 52, u: 16, h: 230 };
    const selected = selectTiles({
      ring: optionBRing,
      cam,
      yaw: 0,
      pitch: 0.04,
      fovRad: 1.2,
      aspect: 16 / 9,
      viewportHeight: 1080,
      quality: 'high',
      refH: 200,
      frustumCull: true,
      maxTiles: 256,
    });
    for (const s of selected) {
      pass.preloadTile(generateSyntheticTile(optionBRing, 'oneill-b', s.key));
    }
    const enc = {
      setPipeline() {},
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed() {},
      end() {},
    } as unknown as GPURenderPassEncoder;
    const ctx = {
      encoder: { beginRenderPass: () => enc, copyTextureToTexture() {} },
      colorView: {},
      depthView: {},
      frameUniforms: {},
      view: {
        ...emptyViewState(),
        ts0: 7,
        s: 52,
        u: 16,
        h: 230,
        yaw: 0,
        pitch: 0.04,
        fovRad: 1.2,
      },
      origin: { absS: 500, u: 16, h: 0 },
      ring: optionBRing,
      timeS: 1,
      quality: 'high',
      width: 1920,
      height: 1080,
      frameSeq: 1,
      prepassRan: true,
    } as unknown as FrameContext;

    pass.encode(ctx);
    const fsSpecs = specCalls.filter((c) => c.entryPoint === 'fs');
    // Pure-land near tiles (< 164 m) inside the land strip keep TER_HAS_WINDOW_CUTOUT=0 for Early-Z (#6263),
    // while window-straddling tiles specialize TER_HAS_WINDOW_CUTOUT=1 (#2521).
    expect(
      fsSpecs.some(
        (c) => c.constants?.TER_HAS_FINE === 1 && c.constants?.TER_HAS_WINDOW_CUTOUT === 0,
      ),
    ).toBe(true);
    expect(
      fsSpecs.some(
        (c) =>
          c.constants?.TER_HAS_FINE === 0 &&
          c.constants?.TER_HAS_AO === 0 &&
          c.constants?.TER_HAS_TRIPLANAR === 0 &&
          c.constants?.TER_HAS_WINDOW_CUTOUT === 1,
      ),
    ).toBe(true);
    pass.destroy();
  });

  it('samples resident CPU tile heights with fine-first LOD lookup, seam wrap, and lifecycle invalidation (#3153)', async () => {
    const { device } = makeMockDevice();
    const ring = debugRing();
    const pass = new TerrainPass({ ringKey: 'terrain-sample-test' });

    // Uninitialized returns null.
    expect(pass.sampleResidentHeight(0, 10, 10)).toBeNull();

    await pass.init(device, ring);
    pass.setRing(ring, 'terrain-sample-test');
    expect(pass.sampleResidentHeight(0, 10, 10)).toBeNull();

    const makeFlatTile = (level: number, ts: number, tu: number, h: number) => ({
      key: { level, ts, tu },
      ringKey: 'terrain-sample-test',
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(h),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
      minH: h,
      maxH: h,
    });

    // Coarse level 2 tile (256 m edge covering ts0 in 0..3, u in 0..256) at 110 m.
    expect(pass.preloadTile(makeFlatTile(2, 0, 0, 110))).toBe(true);
    expect(pass.sampleResidentHeight(1, 32, 128)).toBeCloseTo(110, 4);

    // Finer level 0 tile overriding ts0 = 1, tu = 0 (u in 0..64) at 185.5 m takes priority.
    expect(pass.preloadTile(makeFlatTile(0, 1, 0, 185.5))).toBe(true);
    expect(pass.sampleResidentHeight(1, 32, 32)).toBeCloseTo(185.5, 4);
    // Negative sOffsetM carries into ts0 - 1 (falls back to coarse level 2 tile at 110 m).
    expect(pass.sampleResidentHeight(1, -16, 32)).toBeCloseTo(110, 4);
    // Wrapping past ring circumference (ts0 = tilesAround + 1) hits exact same level 0 tile.
    const tilesL0 = Math.round(ring.circumferenceM / 64);
    expect(pass.sampleResidentHeight(tilesL0 + 1, 32, 32)).toBeCloseTo(185.5, 4);
    // Outside +/-widthM/2 returns null cleanly.
    expect(pass.sampleResidentHeight(1, 32, ring.widthM)).toBeNull();

    // Ring switch invalidates cached CPU heights immediately.
    pass.setRing({ ...ring, seed: 99n }, 'other-ring');
    expect(pass.sampleResidentHeight(1, 32, 32)).toBeNull();

    pass.destroy();
    expect(pass.sampleResidentHeight(1, 32, 32)).toBeNull();
  });

  it('exports pow-free TERRAIN_SHADER_WGSL/F16 with finite TERRAIN_HDR_CAP, usingF16 reset, and 5-arg applySharedColorViewport on encode()', async () => {
    expect(TERRAIN_HDR_CAP).toBe(32);
    expect(TERRAIN_SHADER_WGSL).toBe(buildTerrainShaderWgsl(false));
    expect(TERRAIN_SHADER_F16_WGSL).toBe(buildTerrainShaderWgsl(true));
    const stripComments = (wgsl: string) => wgsl.replace(/\/\/[^\n]*/g, '');
    expect(stripComments(TERRAIN_SHADER_WGSL)).not.toMatch(/\bpow\s*\(/);
    expect(stripComments(TERRAIN_SHADER_F16_WGSL)).not.toMatch(/\bpow\s*\(/);
    expect(TERRAIN_SHADER_WGSL).toContain('const TERRAIN_HDR_CAP: f32 = 32.0;');
    expect(TERRAIN_SHADER_F16_WGSL).toContain('const TERRAIN_HDR_CAP: f32 = 32.0;');
    expect(TERRAIN_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(TERRAIN_SHADER_F16_WGSL).toContain('min(outPeak, TERRAIN_HDR_CAP)');
    // Far surface-helpers.wgsl sandOverride must exclude salt-crust (11u), not bark-smooth (9u) (#5728).
    const expectedSandOverride = `let sandOverride = materialId == 1u && surfaceMat.layerIds.x != ${SURFACE_INDEX.sand}u && surfaceMat.layerIds.x != ${SURFACE_INDEX['salt-crust']}u;`;
    const wrongBarkOverride = `surfaceMat.layerIds.x != ${SURFACE_INDEX['bark-smooth']}u`;
    for (const wgsl of [TERRAIN_SHADER_WGSL, TERRAIN_SHADER_F16_WGSL]) {
      const fnStart = wgsl.indexOf('fn evaluateTerrainSurfaceFar(');
      const fnBodyEnd = wgsl.indexOf('let snowMask =', fnStart);
      expect(fnStart).toBeGreaterThan(-1);
      expect(fnBodyEnd).toBeGreaterThan(fnStart);
      const farPreamble = wgsl.slice(fnStart, fnBodyEnd);
      expect(farPreamble).toContain(expectedSandOverride);
      expect(farPreamble).not.toContain(wrongBarkOverride);
    }

    const { device } = makeMockDevice();
    (device as unknown as { features: Set<string> }).features = new Set(['shader-f16']);
    const ring = debugRing();
    const pass = new TerrainPass({ ringKey: 'terrain-viewport-test' });
    expect(pass.usingF16).toBe(false);
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.usingF16).toBe(pass.shaderF16Enabled);
    pass.setRing(ring, 'terrain-viewport-test');
    pass.preloadTile({
      key: { level: 0, ts: 0, tu: 0 },
      ringKey: 'terrain-viewport-test',
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(10),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
      minH: 10,
      maxH: 10,
    });

    const viewports: Array<readonly [number, number, number, number]> = [];
    const scissors: Array<readonly [number, number, number, number]> = [];
    const encoder = {
      beginRenderPass() {
        return {
          setViewport(x: number, y: number, w: number, h: number) {
            viewports.push([x, y, w, h]);
          },
          setScissorRect(x: number, y: number, w: number, h: number) {
            scissors.push([x, y, w, h]);
          },
          setBindGroup() {},
          setPipeline() {},
          setVertexBuffer() {},
          setIndexBuffer() {},
          drawIndexed() {},
          end() {},
        };
      },
    } as unknown as GPUCommandEncoder;

    const view = emptyViewState();
    view.h = 15;
    const origin = { absS: 0, u: 0, h: 0 };
    // Dynamic resolution scaling: targets.internalWidth/internalHeight < ctx.width/ctx.height.
    pass.encode({
      device,
      encoder,
      view,
      origin,
      ring,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      quality: 'low',
      width: 1280,
      height: 720,
      targets: { internalWidth: 960, internalHeight: 540 },
    } as unknown as FrameContext);
    expect(viewports[0]).toEqual([0, 0, 960, 540]);
    expect(scissors[0]).toEqual([0, 0, 960, 540]);

    // Fallback to ctx.width/ctx.height when targets is absent.
    pass.encode({
      device,
      encoder,
      view,
      origin,
      ring,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      quality: 'low',
      width: 800,
      height: 450,
    } as unknown as FrameContext);
    expect(viewports[1]).toEqual([0, 0, 800, 450]);
    expect(scissors[1]).toEqual([0, 0, 800, 450]);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.shaderF16Enabled).toBe(false);
    expect(pass.lastParamsUploadedBytes).toBe(0);
  });

  it('guards per-channel Metal 3 NaN/+Inf output, normalizes defaulted Option B bands, runs with zero global WebGPU enums, falls back from f16 to f32, and deduplicates #paramsBuffer uploads', async () => {
    // 1. Per-channel Metal-3-safe ordered-comparison NaN/+Inf guard in terrain.wgsl.
    expect(TERRAIN_SHADER_WGSL).toContain(
      'let okRgb = (rawRgb >= vec3<f32>(0.0)) & (rawRgb <= vec3<f32>(1e20));',
    );
    expect(TERRAIN_SHADER_F16_WGSL).toContain(
      'let okRgb = (rawRgb >= vec3<f32>(0.0)) & (rawRgb <= vec3<f32>(1e20));',
    );

    // 2. Option B band normalization handles omitted/non-finite bands on oneill-banded-v1.
    const baseRing = debugRing();
    expect(terrainBandPairCount({ ...baseRing, ends: 'rim', bands: 6 })).toBe(0);
    expect(
      terrainBandPairCount({ ...baseRing, ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      terrainBandPairCount({ ...baseRing, ends: 'caps', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(
      terrainBandPairCount({
        ...baseRing,
        ends: 'caps',
        bands: undefined,
        generator: ' ONeill-Banded-V1 ',
      }),
    ).toBe(3);
    expect(
      terrainBandPairCount({
        ...baseRing,
        ends: 'caps',
        bands: Number.NaN,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(3);
    expect(
      terrainBandPairCount({
        ...baseRing,
        ends: 'caps',
        bands: undefined,
        generator: 'continents-v1',
      }),
    ).toBe(0);

    // 3. Zero global WebGPU enum stubs + shader-f16 -> f32 compile fallback + 0-byte #paramsBuffer dedup.
    const g = globalThis as Record<string, unknown>;
    const savedBuf = g.GPUBufferUsage;
    const savedTex = g.GPUTextureUsage;
    const savedStage = g.GPUShaderStage;
    delete g.GPUBufferUsage;
    delete g.GPUTextureUsage;
    delete g.GPUShaderStage;
    try {
      const { device } = makeMockDevice();
      const d = device as unknown as Record<string, unknown>;
      d.features = new Set(['shader-f16']);
      let paramsWrites = 0;
      const origCreateBuffer = device.createBuffer.bind(device);
      d.createBuffer = (desc: GPUBufferDescriptor) => {
        const b = origCreateBuffer(desc) as unknown as Record<string, unknown>;
        b.label = desc.label;
        return b;
      };
      const q = device.queue as unknown as Record<string, unknown>;
      const origWriteBuffer = device.queue.writeBuffer.bind(device.queue);
      q.writeBuffer = (buf: GPUBuffer, ...rest: unknown[]) => {
        if ((buf as unknown as { label?: string }).label === 'terrain params') {
          paramsWrites++;
        }
        return (origWriteBuffer as (...a: unknown[]) => void)(buf, ...rest);
      };
      d.createShaderModule = (desc: GPUShaderModuleDescriptor) => ({
        label: desc.label,
        code: desc.code,
      });
      d.createRenderPipelineAsync = async (desc: GPURenderPipelineDescriptor) => {
        const mod = desc.vertex.module as unknown as { code?: string };
        if (mod.code?.includes('enable f16;')) {
          throw new Error('simulated driver rejection of shader-f16');
        }
        return {};
      };

      const pass = new TerrainPass({ ringKey: 'terrain-zero-stub' });
      await pass.init(device, baseRing);
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      expect(paramsWrites).toBe(1);
      expect(pass.lastParamsUploadedBytes).toBe(80);

      pass.setRing(baseRing, 'terrain-zero-stub');
      pass.preloadTile({
        key: { level: 0, ts: 0, tu: 0 },
        ringKey: 'terrain-zero-stub',
        heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(10),
        material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
        minH: 10,
        maxH: 10,
      });

      const encoder = {
        beginRenderPass: () => ({
          setViewport() {},
          setScissorRect() {},
          setBindGroup() {},
          setPipeline() {},
          setVertexBuffer() {},
          setIndexBuffer() {},
          drawIndexed() {},
          end() {},
        }),
      } as unknown as GPUCommandEncoder;
      const view = emptyViewState();
      view.h = 15;
      const ctx = {
        device,
        encoder,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring: baseRing,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        quality: 'low' as const,
        width: 320,
        height: 180,
      } as unknown as FrameContext;

      // View.u === 0 matches init #uploadParams -> bit-identical -> 0 bytes uploaded!
      pass.encode(ctx);
      expect(pass.lastParamsUploadedBytes).toBe(0);
      expect(paramsWrites).toBe(1);

      // Moving view.u uploads 64 bytes; repeating identical frame uploads 0 bytes.
      view.u = 42;
      pass.encode(ctx);
      expect(pass.lastParamsUploadedBytes).toBe(80);
      expect(paramsWrites).toBe(2);
      pass.encode(ctx);
      expect(pass.lastParamsUploadedBytes).toBe(0);
      expect(paramsWrites).toBe(2);

      pass.destroy();
      expect(pass.lastParamsUploadedBytes).toBe(0);
      expect(pass.lastUsedF16).toBe(false);
    } finally {
      g.GPUBufferUsage = savedBuf;
      g.GPUTextureUsage = savedTex;
      g.GPUShaderStage = savedStage;
    }
  });

  it('emits single-branch snow sampling and vertex-stage TER_HAS_WATER gating in f32 and f16 WGSL', () => {
    for (const f16 of [false, true]) {
      const wgsl = buildTerrainShaderWgsl(f16);
      expect(wgsl).toContain('override TER_HAS_WATER: bool = true;');
      expect(wgsl).toContain('if (!TER_HAS_WATER || r >= waterLevel)');
      expect(wgsl).toContain('if (TER_HAS_WATER && TER_HAS_SUPPRESS)');
      expect(wgsl).toContain(
        'select(0.0, frame.cameraRing.w * terrain.detail.z + ds * terrain.detail.w, TER_HAS_WINDOW_CUTOUT)',
      );
      const snowIdx = wgsl.indexOf('var sSnow: SurfaceTap;');
      expect(snowIdx).toBeGreaterThan(-1);
      const snowEnd = wgsl.indexOf('let snowCav =', snowIdx);
      expect(snowEnd).toBeGreaterThan(snowIdx);
      const snowBlock = wgsl.slice(snowIdx, snowEnd);
      expect(snowBlock).toContain('sSnow = surfaceSampleLayer(');
      expect(snowBlock).toContain('} else {\n      sSnow = surfaceSamplePlanarTap(');
    }
  });

  it('specializes vertex water/suppress/window constants, keeps slopeTex fragment-only, and guards null inputs', async () => {
    const g = globalThis as Record<string, unknown>;
    g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    let writeBufferCount = 0;
    const terrainBglEntries: Array<{ binding: number; visibility: number }> = [];
    const specCalls: Array<{
      label?: string;
      vertexEntry?: string;
      vertexConstants?: Record<string, number>;
      fragmentEntry?: string;
    }> = [];

    const device = {
      features: new Set(['shader-f16']),
      limits: { maxTextureArrayLayers: 256 },
      createShaderModule: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroupLayout: (desc: {
        label?: string;
        entries?: Array<{ binding: number; visibility: number }>;
      }) => {
        if (desc.label === 'terrain' && desc.entries) {
          terrainBglEntries.push(...desc.entries);
        }
        return {};
      },
      createBindGroup: () => ({}),
      createSampler: () => ({}),
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      queue: {
        writeBuffer() {
          writeBufferCount++;
        },
        writeTexture() {},
      },
      createRenderPipelineAsync: (desc: {
        label?: string;
        vertex?: { entryPoint?: string; constants?: Record<string, number> };
        fragment?: { entryPoint?: string; constants?: Record<string, number> };
      }) => {
        if (desc.vertex?.constants || desc.fragment?.constants) {
          specCalls.push({
            label: desc.label,
            vertexEntry: desc.vertex?.entryPoint,
            vertexConstants: desc.vertex?.constants,
            fragmentEntry: desc.fragment?.entryPoint,
          });
        }
        return Promise.resolve({ label: desc.label ?? 'unknown' } as unknown as GPURenderPipeline);
      },
    } as unknown as GPUDevice;

    const openRing = debugRing();
    const pass = new TerrainPass({
      ringKey: 'dry-open',
      initialQuality: 'high',
      detail: false,
      surfaces: true,
      suppressFlatWaterBeforeM: 180,
      frustumCull: true,
      surfaceAutoStream: false,
    });
    await pass.init(device, openRing);

    const b4 = terrainBglEntries.find((e) => e.binding === 4);
    const b6 = terrainBglEntries.find((e) => e.binding === 6);
    expect(b4?.visibility).toBe(2);
    expect(b6?.visibility).toBe(2);

    const passEnc = {
      setPipeline() {},
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed() {},
      end() {},
    } as unknown as GPURenderPassEncoder;
    const makeTile = (level: number, ts: number, tu: number, h: number) => ({
      key: { level, ts, tu },
      ringKey: 'dry-open',
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(h),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
      minH: h,
      maxH: h,
    });

    const cam = { ts0: 0, s: 16, u: 16, h: 45 };
    const selected = selectTiles({
      ring: openRing,
      cam,
      yaw: 0,
      pitch: -0.1,
      fovRad: 1.2,
      aspect: 16 / 9,
      viewportHeight: 1080,
      quality: 'high',
      refH: 25,
      frustumCull: true,
      maxTiles: 256,
    });
    for (const s of selected) {
      pass.preloadTile(makeTile(s.key.level, s.key.ts, s.key.tu, 25));
    }

    const baseCtx = {
      encoder: { beginRenderPass: () => passEnc, copyTextureToTexture() {} },
      colorView: {},
      depthView: {},
      frameUniforms: {},
      view: { ...emptyViewState(), ...cam, yaw: 0, pitch: -0.1, fovRad: 1.2 },
      origin: { absS: 16, u: 16, h: 45 },
      ring: openRing,
      timeS: 1,
      quality: 'high',
      width: 1920,
      height: 1080,
      frameSeq: 1,
      prepassRan: true,
    } as unknown as FrameContext;

    // Missing render pass or missing render views short-circuit before queue.writeBuffer.
    const writesBeforeGuard = writeBufferCount;
    pass.prepass(baseCtx, null as unknown as GPURenderPassEncoder);
    pass.encode({ ...baseCtx, colorView: undefined } as unknown as FrameContext);
    expect(writeBufferCount).toBe(writesBeforeGuard);

    // Dry open ring tiles specialize all prepass & color vertex stages with WATER=0, SUPPRESS=0, WINDOW=0.
    pass.prepass(baseCtx, passEnc);
    await pass.waitForPendingPipelines();
    pass.prepass(baseCtx, passEnc);
    pass.encode(baseCtx);
    // Dry open ring tiles without cutouts or rim-edge tiles take the lean prepass entry points (#5834).
    const vsPre = specCalls.find((c) => c.vertexEntry === 'vsPrepassLean');
    const vsPreFar = specCalls.find(
      (c) => c.vertexEntry === 'vsPrepassFarLean' || c.vertexEntry === 'vsPrepassFar',
    );
    const vsColor = specCalls.find((c) => c.vertexEntry === 'vs' && c.fragmentEntry === 'fs');
    const vsFar = specCalls.find(
      (c) => c.vertexEntry === 'vs' && c.fragmentEntry === 'fsSurfacesFar',
    );
    expect(vsPre?.vertexConstants).toEqual({
      TER_HAS_WATER: 0,
      TER_HAS_SUPPRESS: 0,
      TER_HAS_WINDOW_CUTOUT: 0,
    });
    expect(vsPreFar?.vertexConstants).toEqual({
      TER_HAS_WATER: 0,
      TER_HAS_SUPPRESS: 0,
      TER_HAS_WINDOW_CUTOUT: 0,
    });
    expect(vsColor?.vertexConstants).toEqual({
      TER_HAS_WATER: 0,
      TER_HAS_SUPPRESS: 0,
      TER_HAS_WINDOW_CUTOUT: 0,
    });
    expect(vsFar?.vertexConstants).toEqual({
      TER_HAS_WATER: 0,
      TER_HAS_SUPPRESS: 0,
      TER_HAS_WINDOW_CUTOUT: 0,
    });

    // M1 dry open ring also specializes vs with WATER=0, SUPPRESS=0, WINDOW=0.
    pass.setSurfacesEnabled(false);
    pass.encode({ ...baseCtx, frameSeq: 2 } as unknown as FrameContext);
    const vsM1 = specCalls.find((c) => c.vertexEntry === 'vs' && c.fragmentEntry === 'fsM1');
    expect(vsM1?.vertexConstants).toEqual({
      TER_HAS_WATER: 0,
      TER_HAS_SUPPRESS: 0,
      TER_HAS_WINDOW_CUTOUT: 0,
    });

    // Switching to an Option B ring and coastal/submerged tiles turns on WATER=1, SUPPRESS=1, WINDOW=1.
    specCalls.length = 0;
    const optionBRing = {
      ...debugRing(),
      circumferenceM: 1024,
      radiusM: 1024 / (2 * Math.PI),
      ends: 'caps' as const,
      bands: 6,
    };
    pass.setSurfacesEnabled(true);
    pass.setRing(optionBRing, 'wet-caps');
    const selB = selectTiles({
      ring: optionBRing,
      cam,
      yaw: 0,
      pitch: -0.1,
      fovRad: 1.2,
      aspect: 16 / 9,
      viewportHeight: 1080,
      quality: 'high',
      refH: -5,
      frustumCull: true,
      maxTiles: 256,
    });
    for (const s of selB) {
      pass.preloadTile({
        ...makeTile(s.key.level, s.key.ts, s.key.tu, -5),
        ringKey: 'wet-caps',
      });
    }
    const capsCtx = {
      ...baseCtx,
      ring: optionBRing,
      frameSeq: 3,
    } as unknown as FrameContext;
    pass.prepass(capsCtx, passEnc);
    pass.encode(capsCtx);
    const vsCapsSolid = specCalls.find(
      (c) =>
        c.vertexEntry === 'vs' &&
        c.fragmentEntry === 'fs' &&
        c.vertexConstants?.TER_HAS_WINDOW_CUTOUT === 0,
    );
    const vsCapsCutout = specCalls.find(
      (c) =>
        c.vertexEntry === 'vs' &&
        c.fragmentEntry === 'fs' &&
        c.vertexConstants?.TER_HAS_WINDOW_CUTOUT === 1,
    );
    const vsPreCaps = specCalls.find((c) => c.vertexEntry === 'vsPrepass');
    expect(vsCapsSolid?.vertexConstants).toEqual({
      TER_HAS_WATER: 1,
      TER_HAS_SUPPRESS: 1,
      TER_HAS_WINDOW_CUTOUT: 0,
    });
    expect(vsCapsCutout?.vertexConstants).toEqual({
      TER_HAS_WATER: 1,
      TER_HAS_SUPPRESS: 1,
      TER_HAS_WINDOW_CUTOUT: 1,
    });
    expect(vsPreCaps?.vertexConstants).toEqual({
      TER_HAS_WATER: 1,
      TER_HAS_SUPPRESS: 1,
      TER_HAS_WINDOW_CUTOUT: 1,
    });

    pass.destroy();
  });

  it('uses shader-f16 octahedral prepass helpers with < 1/255 f32 parity across octants (#736, #794)', () => {
    const f32Wgsl = buildTerrainShaderWgsl(false);
    const f16Wgsl = buildTerrainShaderWgsl(true);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    for (const wgsl of [f32Wgsl, f16Wgsl]) {
      expect(wgsl).toContain('fn terrainOctEncodeH(n: tv3) -> tv2');
      expect(wgsl).toContain('fn surfaceOctEncodeH(n: sm_v3) -> sm_v2');
      expect(wgsl).toContain('fn surfaceRotateToWorldH(');
      expect(wgsl).toContain('tf(1e-4)');
      expect(wgsl).toContain('sm_f(1e-4)');
    }

    // Simulate binary16 quantization (10-bit significand in [0, 1] range) vs f32 octEncode.
    const quantF16 = (x: number): number => {
      if (x === 0) return 0;
      const sign = x < 0 ? -1 : 1;
      const ax = Math.abs(x);
      if (ax < 2 ** -14) return 0;
      const exp = Math.floor(Math.log2(ax));
      const scale = 2 ** (10 - exp);
      return sign * (Math.round(ax * scale) / scale);
    };
    const oct16 = (nx: number, ny: number, nz: number): [number, number] => {
      const qx = quantF16(nx);
      const qy = quantF16(ny);
      const qz = quantF16(nz);
      const l1 = quantF16(Math.abs(qx) + Math.abs(qy) + Math.abs(qz));
      let px = quantF16(qx / Math.max(l1, 1e-4));
      let py = quantF16(qy / Math.max(l1, 1e-4));
      if (qz < 0) {
        const ox = quantF16((1 - Math.abs(py)) * (px >= 0 ? 1 : -1));
        const oy = quantF16((1 - Math.abs(px)) * (py >= 0 ? 1 : -1));
        px = ox;
        py = oy;
      }
      return [quantF16(px * 0.5 + 0.5), quantF16(py * 0.5 + 0.5)];
    };

    let maxDecodedDiff = 0;
    let maxUvDiff = 0;
    for (let i = 0; i < 180; i++) {
      const phi = (i / 180) * Math.PI * 2;
      const z = ((i % 19) - 9) / 9;
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      const x = r * Math.cos(phi);
      const y = r * Math.sin(phi);
      const a = octEncode(x, y, z);
      const b = oct16(x, y, z);
      const da = octDecode(a[0], a[1]);
      const db = octDecode(b[0], b[1]);
      maxDecodedDiff = Math.max(
        maxDecodedDiff,
        Math.abs(da[0] - db[0]),
        Math.abs(da[1] - db[1]),
        Math.abs(da[2] - db[2]),
      );
      if (Math.abs(x) > 1e-4 && Math.abs(y) > 1e-4) {
        maxUvDiff = Math.max(maxUvDiff, Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
      }
    }
    expect(maxDecodedDiff).toBeLessThan(1 / 255);
    expect(maxUvDiff).toBeLessThan(1 / 255);

    const prepassStart = f32Wgsl.indexOf('fn surfaceSampleFineNormalPlanar(');
    const prepassEnd = f32Wgsl.indexOf('fn evaluateTerrainSurface(');
    expect(prepassStart).toBeGreaterThan(-1);
    expect(prepassEnd).toBeGreaterThan(prepassStart);
    const prepassSlice = f32Wgsl.slice(prepassStart, prepassEnd);
    expect(prepassSlice).toContain('surfaceNormalTex');
    expect(prepassSlice).not.toContain('surfaceHrTex');
  });

  it('uses shader-f16 fragment lighting, noise-cache reuse, and steep-slope gates with finite f32 parity (#736)', () => {
    const f32Wgsl = buildTerrainShaderWgsl(false);
    const f16Wgsl = buildTerrainShaderWgsl(true);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');

    for (const wgsl of [f32Wgsl, f16Wgsl]) {
      // Fragment lighting in tf/tv3 with f32 view-direction & GGX denominator guards.
      expect(wgsl).toContain('let Nh = tv3(N);');
      expect(wgsl).toContain('let ndotlH = clamp(dot(Nh, Lh), tf(0.0), tf(1.0));');
      expect(wgsl).toContain('let V = -in.camRelPos * invDist;');
      expect(wgsl).toContain(
        'let Hh = select(Nh, hvSum * inverseSqrt(max(hvLen2, tf(1e-4))), hvLen2 > tf(1e-4));',
      );
      expect(wgsl).toContain('let ndothW = clamp(f32(dot(Nwh, Hh)), 0.0, 1.0);');
      expect(wgsl).toContain('let ggxD = a2 / (3.14159265 * denom * denom);');
      expect(wgsl).toContain('let unifiedOcean = evaluateUnifiedOceanSurface(');

      // Procedural strata, cliff, talus, sastrugi, and far-canopy f16 + cache/gate optimizations.
      expect(wgsl).toContain(
        'let phase = sm_f((fract(heightM * invStepM + warp + 0.5) - 0.5) * SURFACE_TAU);',
      );
      expect(wgsl).toContain('let radA = sm_f((fract(phaseA + 0.5) - 0.5) * SURFACE_TAU);');
      expect(wgsl).toContain('if (d < 1400.0 && nearCrev * weightH > sm_f(0.001))');
      expect(wgsl).toContain('fn applyTalusScreeTransitionCore(');
      expect(wgsl).toContain('if (!hasApron)');
      expect(wgsl).toContain('fn applyFarForestCanopyCore(');
      expect(wgsl).toContain('if (!hasStandX)');
      expect(wgsl).toContain('if (bumpFade > sm_f(0.005))');
      expect(wgsl).toContain('if (nearFade > sm_f(0.001))');
      expect(wgsl).toContain('if (hasMidNoise)');
      expect(wgsl).toContain('else if (midGradFade > 0.001)');
      expect(wgsl).toContain(
        'if (TER_HAS_GEOLOGY && slope > 0.30 && d < 4800.0 && materialId != 0u && snowMask < 0.95)',
      );
      expect(wgsl).toContain(
        'if (TER_HAS_CANOPY && materialId == 2u && d > 260.0 && d < 26000.0 && slope < 0.38 && snowMask < 0.95)',
      );
      expect(wgsl).toContain('if (d < 5500.0 && slope < 0.62)');
    }

    // Binary16 rounding helper (IEEE 754 half precision: 10-bit mantissa, max 65504, min normal 2^-14).
    const quantF16 = (x: number): number => {
      if (!Number.isFinite(x)) return x;
      if (x === 0) return 0;
      const sign = x < 0 ? -1 : 1;
      const ax = Math.abs(x);
      if (ax > 65504) return sign * Number.POSITIVE_INFINITY;
      if (ax < 2 ** -14) return 0;
      const exp = Math.floor(Math.log2(ax));
      const scale = 2 ** (10 - exp);
      return sign * (Math.round(ax * scale) / scale);
    };

    // 1) Blinn-Phong land lighting, Schlick Fresnel, and f32-guarded GGX water spec parity.
    let maxLightingDiff = 0;
    let maxFresnelDiff = 0;
    for (let i = 0; i < 64; i++) {
      const sunEl = 0.05 + (i / 63) * 1.45;
      const viewAz = (i * 0.73) % (Math.PI * 2);
      const L = [Math.cos(sunEl), 0, Math.sin(sunEl)] as const;
      const V = [Math.cos(viewAz) * 0.7, Math.sin(viewAz) * 0.7, Math.sqrt(1 - 0.49)] as const;
      const N = [0.15, -0.1, Math.sqrt(1 - 0.15 * 0.15 - 0.1 * 0.1)] as const;
      const roughness = 0.12 + ((i % 8) / 7) * 0.84;

      // f32 reference
      const ndotl32 = Math.max(0, Math.min(1, N[0] * L[0] + N[1] * L[1] + N[2] * L[2]));
      const h32: readonly [number, number, number] = [L[0] + V[0], L[1] + V[1], L[2] + V[2]];
      const hLen32 = Math.hypot(h32[0], h32[1], h32[2]);
      const ndoth32 = Math.max(
        0,
        Math.min(1, (N[0] * h32[0] + N[1] * h32[1] + N[2] * h32[2]) / hLen32),
      );
      const shin32 = 96 + (4 - 96) * (roughness * roughness);
      const specW32 = 0.32 + (0.02 - 0.32) * roughness;
      const spec32 = ndoth32 > 1e-4 ? 2 ** (Math.log2(ndoth32) * shin32) * specW32 : 0;
      const omv32 = 1 - Math.max(0.001, Math.min(1, N[0] * V[0] + N[1] * V[1] + N[2] * V[2]));
      const fres32 = 0.02 + 0.98 * omv32 ** 5;

      // f16 path
      const Nh: readonly [number, number, number] = [
        quantF16(N[0]),
        quantF16(N[1]),
        quantF16(N[2]),
      ];
      const Lh: readonly [number, number, number] = [
        quantF16(L[0]),
        quantF16(L[1]),
        quantF16(L[2]),
      ];
      const Vh: readonly [number, number, number] = [
        quantF16(V[0]),
        quantF16(V[1]),
        quantF16(V[2]),
      ];
      const rh = quantF16(roughness);
      const ndotl16 = Math.max(
        0,
        Math.min(1, quantF16(Nh[0] * Lh[0] + Nh[1] * Lh[1] + Nh[2] * Lh[2])),
      );
      const h16: readonly [number, number, number] = [
        quantF16(Lh[0] + Vh[0]),
        quantF16(Lh[1] + Vh[1]),
        quantF16(Lh[2] + Vh[2]),
      ];
      const hLen216 = quantF16(h16[0] * h16[0] + h16[1] * h16[1] + h16[2] * h16[2]);
      const invH16 = quantF16(1 / Math.sqrt(Math.max(hLen216, quantF16(1e-4))));
      const Hh: readonly [number, number, number] = [
        quantF16(h16[0] * invH16),
        quantF16(h16[1] * invH16),
        quantF16(h16[2] * invH16),
      ];
      const ndoth16 = Math.max(
        0,
        Math.min(1, quantF16(Nh[0] * Hh[0] + Nh[1] * Hh[1] + Nh[2] * Hh[2])),
      );
      const r216 = quantF16(rh * rh);
      const shin16 = quantF16(96 + (4 - 96) * r216);
      const specW16 = quantF16(0.32 + (0.02 - 0.32) * rh);
      const spec16 =
        ndoth16 > quantF16(1e-4)
          ? quantF16(quantF16(2 ** quantF16(Math.log2(ndoth16) * shin16)) * specW16)
          : 0;
      const omv16 = quantF16(
        1 -
          Math.max(
            quantF16(0.001),
            Math.min(1, quantF16(Nh[0] * Vh[0] + Nh[1] * Vh[1] + Nh[2] * Vh[2])),
          ),
      );
      const omv216 = quantF16(omv16 * omv16);
      const fres16 = quantF16(0.02 + quantF16(0.98 * quantF16(quantF16(omv216 * omv216) * omv16)));

      expect(Number.isFinite(spec16)).toBe(true);
      expect(Number.isFinite(fres16)).toBe(true);
      maxLightingDiff = Math.max(
        maxLightingDiff,
        Math.abs(ndotl32 - ndotl16),
        Math.abs(spec32 - spec16),
      );
      maxFresnelDiff = Math.max(maxFresnelDiff, Math.abs(fres32 - fres16));

      // Guarded f32 GGX denominator even when f16 dot product slightly exceeds 1.0 before clamping.
      const ndothW = Math.max(0, Math.min(1, quantF16(1.0009765625)));
      const a = Math.max(0.025, rh * rh);
      const a2 = a * a;
      const denom = ndothW * ndothW * (a2 - 1) + 1;
      const ggxD = a2 / (Math.PI * denom * denom);
      expect(Number.isFinite(ggxD) && ggxD > 0).toBe(true);
    }
    expect(maxLightingDiff).toBeLessThan(1 / 255);
    expect(maxFresnelDiff).toBeLessThan(1 / 255);

    // 2) Wrapped strata Chebyshev (s1..c9) & cliff sedimentary bedding parity across large altitudes.
    const TAU = Math.PI * 2;
    let maxStrataDiff = 0;
    for (const hM of [-850, 0, 127.4, 2480.7, 11920.3]) {
      const wrapped32 = (((((hM * 0.08 + 0.5) % 1) + 1) % 1) - 0.5) * TAU;
      const s1_32 = Math.sin(wrapped32);
      const c1_32 = Math.cos(wrapped32);
      const s2_32 = 2 * s1_32 * c1_32;
      const c2_32 = c1_32 * c1_32 - s1_32 * s1_32;
      const s4_32 = 2 * s2_32 * c2_32;
      const c4_32 = c2_32 * c2_32 - s2_32 * s2_32;
      const s8_32 = 2 * s4_32 * c4_32;
      const c8_32 = c4_32 * c4_32 - s4_32 * s4_32;
      const s9_32 = s8_32 * c1_32 + c8_32 * s1_32;
      const c9_32 = c8_32 * c1_32 - s8_32 * s1_32;
      const band32 =
        (0.5 + 0.5 * s1_32) * 0.58 +
        (0.5 + 0.5 * (s4_32 * 0.40848744 + c4_32 * 0.91276394)) * 0.28 +
        (0.5 + 0.5 * (s9_32 * -0.66627602 + c9_32 * 0.74570521)) * 0.14;

      const p16 = quantF16(wrapped32);
      const s1_16 = quantF16(Math.sin(p16));
      const c1_16 = quantF16(Math.cos(p16));
      const s2_16 = quantF16(2 * quantF16(s1_16 * c1_16));
      const c2_16 = quantF16(quantF16(c1_16 * c1_16) - quantF16(s1_16 * s1_16));
      const s4_16 = quantF16(2 * quantF16(s2_16 * c2_16));
      const c4_16 = quantF16(quantF16(c2_16 * c2_16) - quantF16(s2_16 * s2_16));
      const s8_16 = quantF16(2 * quantF16(s4_16 * c4_16));
      const c8_16 = quantF16(quantF16(c4_16 * c4_16) - quantF16(s4_16 * s4_16));
      const s9_16 = quantF16(quantF16(s8_16 * c1_16) + quantF16(c8_16 * s1_16));
      const c9_16 = quantF16(quantF16(c8_16 * c1_16) - quantF16(s8_16 * s1_16));
      const band16 = quantF16(
        quantF16(quantF16(0.5 + quantF16(0.5 * s1_16)) * quantF16(0.58)) +
          quantF16(
            quantF16(
              0.5 +
                quantF16(
                  0.5 *
                    quantF16(
                      quantF16(s4_16 * quantF16(0.40848744)) +
                        quantF16(c4_16 * quantF16(0.91276394)),
                    ),
                ),
            ) * quantF16(0.28),
          ) +
          quantF16(
            quantF16(
              0.5 +
                quantF16(
                  0.5 *
                    quantF16(
                      quantF16(s9_16 * quantF16(-0.66627602)) +
                        quantF16(c9_16 * quantF16(0.74570521)),
                    ),
                ),
            ) * quantF16(0.14),
          ),
      );
      expect(Number.isFinite(band16)).toBe(true);
      maxStrataDiff = Math.max(maxStrataDiff, Math.abs(band32 - band16));
    }
    expect(maxStrataDiff).toBeLessThan(0.01);
  });

  it('gates TER_HAS_DIG_CUTOUT specialization, deduplicates vertical stacks, caps nearest 256, stitches adjacent seams, and resets on setRing/destroy', async () => {
    const ring = debugRing();
    const specCalls: Array<{
      entryPoint: string;
      constants?: Record<string, number>;
    }> = [];
    const cutoutUploads: Array<{ u32: Uint32Array; f32: Float32Array }> = [];
    let cutoutBufferRef: unknown = null;

    const passEnc = {
      setViewport() {},
      setPipeline() {},
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed() {},
      end() {},
    } as unknown as GPURenderPassEncoder;

    const device = {
      features: new Set<string>(['shader-f16']),
      limits: { maxTextureArrayLayers: 64 },
      createBuffer(desc: { label?: string; size: number }) {
        const buf = { label: desc.label, size: desc.size, destroy() {} };
        if (desc.label === 'terrain dig cutouts') cutoutBufferRef = buf;
        return buf;
      },
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createSampler: () => ({}),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroup: () => ({}),
      createRenderPipeline: () => ({}),
      createRenderPipelineAsync(desc: {
        fragment?: { entryPoint?: string; constants?: Record<string, number> };
      }) {
        if (desc.fragment?.constants) {
          specCalls.push({
            entryPoint: desc.fragment.entryPoint ?? '',
            constants: desc.fragment.constants,
          });
        }
        return Promise.resolve({});
      },
      queue: {
        writeBuffer(
          buf: unknown,
          _off: number,
          data: ArrayBuffer | ArrayBufferView,
          dataOffset = 0,
          size?: number,
        ) {
          if (buf !== cutoutBufferRef) return;
          const bytes =
            data instanceof ArrayBuffer
              ? new Uint8Array(data, dataOffset, size ?? data.byteLength - dataOffset)
              : new Uint8Array(
                  data.buffer,
                  data.byteOffset + dataOffset,
                  size ?? data.byteLength - dataOffset,
                );
          const copy = bytes.slice();
          cutoutUploads.push({
            u32: new Uint32Array(copy.buffer),
            f32: new Float32Array(copy.buffer),
          });
        },
        writeTexture() {},
      },
    } as unknown as GPUDevice;

    const pass = new TerrainPass({
      ringKey: 'dig-cutout-ring',
      initialQuality: 'high',
      surfaces: true,
      surfaceAutoStream: false,
      cacheConfig: { capacity: 32 },
    });
    await pass.init(device, ring);

    const cam = { ts0: 0, s: 8, u: 8, h: 20 };
    const sel = selectTiles({
      ring,
      cam,
      yaw: 0,
      pitch: -0.25,
      fovRad: 1.2,
      aspect: 16 / 9,
      viewportHeight: 1080,
      quality: 'high',
      refH: 10,
      frustumCull: true,
      maxTiles: 32,
    });
    for (const s of sel) {
      pass.preloadTile(generateSyntheticTile(ring, 'dig-cutout-ring', s.key));
    }

    const mkCtx = (seq: number): FrameContext =>
      ({
        encoder: { beginRenderPass: () => passEnc },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: {
          ...emptyViewState(),
          ts0: cam.ts0,
          s: cam.s,
          u: cam.u,
          h: cam.h,
          yaw: 0,
          pitch: -0.25,
          fovRad: 1.2,
        },
        origin: { absS: cam.s, u: cam.u, h: cam.h },
        ring,
        timeS: seq,
        quality: 'high',
        width: 1920,
        height: 1080,
        frameSeq: seq,
        prepassRan: true,
      }) as unknown as FrameContext;

    // 1. With 0 cutouts: TER_HAS_DIG_CUTOUT specializes to 0 everywhere and steady-state writes 0 bytes.
    const uploadsAfterInit = cutoutUploads.length;
    pass.prepass(mkCtx(1), passEnc);
    pass.encode(mkCtx(1));
    expect(cutoutUploads.length).toBe(uploadsAfterInit);
    expect(specCalls.length).toBeGreaterThan(0);
    for (const call of specCalls) {
      // Lean prepass fragments (#5834) read no overrides, so they cannot carry TER_HAS_DIG_CUTOUT.
      if (call.entryPoint.endsWith('Lean')) {
        expect(call.constants?.TER_HAS_DIG_CUTOUT).toBeUndefined();
      } else {
        expect(call.constants?.TER_HAS_DIG_CUTOUT).toBe(0);
      }
    }

    // 2. Register 2 adjacent horizontal chunks + 1 vertical stack duplicate + invalid entries.
    specCalls.length = 0;
    const mixed: TerrainDigCutoutRect[] = [
      { key: '0,0,0', origin: { ts0: 0, s: 0, u: 0, h: 0 }, spanM: 16 },
      // Vertical duplicate at ch=1 shares (s=0, u=0, spanM=16) and must deduplicate.
      { key: '0,0,1', origin: { ts0: 0, s: 0, u: 0, h: 16 }, spanM: 16 },
      // Adjacent +s neighbor shares seam at s = 15.5 (ds = 7.5 relative to cam.s = 8).
      { key: '1,0,0', origin: { ts0: 0, s: 16, u: 0, h: 0 }, spanM: 16 },
      // Invalid entries must be silently ignored.
      { key: '', origin: { ts0: 0, s: 0, u: 0, h: 0 }, spanM: 16 },
      { key: 'bad-span', origin: { ts0: 0, s: 0, u: 0, h: 0 }, spanM: 0 },
      { key: 'bad-nan', origin: { ts0: 0, s: Number.NaN, u: 0, h: 0 }, spanM: 16 },
    ];
    pass.setDigCutouts(mixed);
    expect(pass.digCutoutCount).toBe(3);

    pass.prepass(mkCtx(2), passEnc);
    await pass.waitForPendingPipelines();
    specCalls.length = 0;
    pass.prepass(mkCtx(2), passEnc);
    pass.encode(mkCtx(2));
    expect(specCalls.length).toBeGreaterThan(0);
    for (const call of specCalls) {
      expect(call.constants?.TER_HAS_DIG_CUTOUT).toBe(1);
    }
    const latest = cutoutUploads[cutoutUploads.length - 1];
    expect(latest).toBeDefined();
    // Contiguous vertical stack (h=0..16 + h=16..32) merges to 1 box -> 2 total cutout boxes.
    expect(latest?.u32[0]).toBe(2);
    // Header layout: [0..3]=meta, [4..7]=unionSU, [8..11]=unionH, [12+i*8..]=boxes[i].{su,h}.
    // Chunk 0 (s=0 -> ds=-8, dual [-8.5, 7.5], h=[0, 32] -> dual [-0.5, 31.5]):
    // outer -s inset (+0.55 -> -7.95); +s keeps outer inset (6.95) because neighbor 1,0,0 only
    // covers h=[0,16] and leaves h=[16,32] uncovered; outer h insets [0.05, 30.95].
    expect(latest?.f32[12]).toBeCloseTo(-7.95, 4);
    expect(latest?.f32[14]).toBeCloseTo(6.95, 4);
    expect(latest?.f32[16]).toBeCloseTo(0.05, 4);
    expect(latest?.f32[17]).toBeCloseTo(30.95, 4);
    // Chunk 1 (s=16 -> ds=+8, dual [7.5, 23.5], h=[0, 16] -> dual [-0.5, 15.5]):
    // shared -s seam exact 7.5 (fully covered by Chunk 0's h=[0,32]), outer +s inset (22.95),
    // outer h insets [0.05, 14.95].
    expect(latest?.f32[20]).toBeCloseTo(7.5, 4);
    expect(latest?.f32[22]).toBeCloseTo(22.95, 4);
    expect(latest?.f32[24]).toBeCloseTo(0.05, 4);
    expect(latest?.f32[25]).toBeCloseTo(14.95, 4);

    // Adding 1,0,1 completes full-height coverage so BOTH boxes stitch at exact shared seam 7.5.
    pass.setDigCutouts([
      ...mixed,
      { key: '1,0,1', origin: { ts0: 0, s: 16, u: 0, h: 16 }, spanM: 16 },
    ]);
    pass.prepass(mkCtx(3), passEnc);
    const fullAdj = cutoutUploads[cutoutUploads.length - 1];
    expect(fullAdj?.u32[0]).toBe(2);
    expect(fullAdj?.f32[14]).toBeCloseTo(7.5, 4);
    expect(fullAdj?.f32[20]).toBeCloseTo(7.5, 4);

    // 3. Steady-state frame at identical camera skips re-uploading the uniform buffer.
    const uploadsBeforeSteady = cutoutUploads.length;
    pass.prepass(mkCtx(4), passEnc);
    expect(cutoutUploads.length).toBe(uploadsBeforeSteady);

    // 4. Overflow > 256 footprints keeps nearest 256 to the camera.
    const many: TerrainDigCutoutRect[] = [];
    for (let i = 0; i < MAX_TERRAIN_DIG_CUTOUTS + 20; i++) {
      many.push({
        key: `far-${i}`,
        origin: { ts0: 0, s: (i + 1) * 32, u: 0, h: 0 },
        spanM: 16,
      });
    }
    // Add one right at camera at the very end of the array.
    many.push({ key: 'nearest', origin: { ts0: 0, s: 0, u: 0, h: 0 }, spanM: 16 });
    pass.setDigCutouts(many);
    pass.prepass(mkCtx(4), passEnc);
    const capped = cutoutUploads[cutoutUploads.length - 1];
    expect(capped?.u32[0]).toBe(MAX_TERRAIN_DIG_CUTOUTS);
    // Nearest chunk (ds = -8, sMin = -7.95) must be kept inside union bounds.
    expect(capped?.f32[4]).toBeCloseTo(-7.95, 3);

    // 5. Vertically disjoint chunks in the same (s, u) column stay distinct 3D boxes, and live
    //    DiggingPass providers filter cutouts to actually drawn/bounded chunks (#5785).
    pass.setDigCutouts([
      { key: '0,0,11', origin: { ts0: 0, s: 0, u: 0, h: 176 }, spanM: 16 },
      { key: '0,0,13', origin: { ts0: 0, s: 0, u: 0, h: 208 }, spanM: 16 },
    ]);
    pass.prepass(mkCtx(5), passEnc);
    const disjoint = cutoutUploads[cutoutUploads.length - 1];
    expect(disjoint?.u32[0]).toBe(2);
    expect(disjoint?.f32[16]).toBeCloseTo(176.05, 3);
    expect(disjoint?.f32[17]).toBeCloseTo(190.95, 3);
    expect(disjoint?.f32[24]).toBeCloseTo(208.05, 3);
    expect(disjoint?.f32[25]).toBeCloseTo(222.95, 3);

    // Live DiggingPass provider returning 0 drawn chunks (e.g. pending/0-tri ghost chunks)
    // suppresses cutout upload cleanly so TerrainPass never punches holes ahead of DiggingPass.
    const emptyProvider = {
      name: 'digging',
      order: 205,
      init: async () => {},
      encode() {},
      destroy() {},
      collectActiveCutouts: () => 0,
    };
    const mkCtxWithPasses = (seq: number, passes: unknown[]): FrameContext =>
      ({
        ...(mkCtx(seq) as unknown as Record<string, unknown>),
        passes,
      }) as unknown as FrameContext;
    pass.prepass(mkCtxWithPasses(6, [emptyProvider]), passEnc);
    expect(cutoutUploads[cutoutUploads.length - 1]?.u32[0]).toBe(0);

    // Live DiggingPass provider returning a partial-footprint sloped chunk tightens non-adjacent
    // outer bounds against actual meshed vertices (`boundsU = [12.98, 15.97]` -> uMin = du + 13.03).
    const partialProvider = {
      name: 'digging',
      order: 205,
      init: async () => {},
      encode() {},
      destroy() {},
      collectActiveCutouts: (_ctx: FrameContext, out: Record<string, unknown>[]) => {
        out[0] = {
          ts0: 0,
          s: 0,
          u: 0,
          h: 240,
          spanM: 16,
          hasBounds: true,
          minS: -0.8,
          maxS: 15.86,
          minU: 12.98,
          maxU: 15.97,
          minH: -0.99,
          maxH: 0.39,
        };
        return 1;
      },
    };
    pass.prepass(mkCtxWithPasses(7, [partialProvider]), passEnc);
    const tightened = cutoutUploads[cutoutUploads.length - 1];
    expect(tightened?.u32[0]).toBe(1);
    // cam.u = 8 -> du = -8, boundMinU = 12.98 -> uMin = -8 + 12.98 + 0.05 = 5.03 (not -7.95!).
    expect(tightened?.f32[13]).toBeCloseTo(5.03, 2);
    expect(tightened?.f32[15]).toBeCloseTo(6.95, 2);
    expect(tightened?.f32[16]).toBeCloseTo(240.05, 2);
    expect(tightened?.f32[17]).toBeCloseTo(254.95, 2);

    // 6. setRing to a different ring resets cutouts cleanly and re-enables TER_HAS_DIG_CUTOUT = 0.
    pass.setRing({ ...ring, name: 'other-ring' }, 'other-ring-key');
    expect(pass.digCutoutCount).toBe(0);

    // 7. destroy() also clears active cutouts.
    pass.setDigCutouts([{ key: 'c0', origin: { ts0: 0, s: 0, u: 0, h: 0 }, spanM: 16 }]);
    expect(pass.digCutoutCount).toBe(1);
    pass.destroy();
    expect(pass.digCutoutCount).toBe(0);
  });

  it('derives exact terrainParentMatUv, gates fragment TER_HAS_WATER/TER_HAS_WET, and promotes flying/ring-near buckets (#4722)', async () => {
    // 1. Structural WGSL guards: no parentUv varying, no dpdx(pMatUv), fragment TER_HAS_WATER DCE,
    //    water-free sampleMatFootprint fast path, and triplanar-gated surfDx/surfDy.z.
    for (const f16 of [false, true]) {
      const wgsl = buildTerrainShaderWgsl(f16);
      expect(wgsl).toContain('fn terrainParentMatUv(');
      expect(wgsl).not.toContain('parentUv: vec2<f32>');
      expect(wgsl).not.toContain('dpdx(pMatUv)');
      expect(wgsl).not.toContain('dpdy(pMatUv)');
      expect(wgsl).toContain('if (!excludeWater) {');
      expect(wgsl).toContain('if (TER_HAS_WATER && shoreWater > 0.02) {');
      expect(wgsl).toContain('if (TER_HAS_TRIPLANAR) {\n    surfDx = dpdx(surfDetailPos);');
      expect(wgsl).toContain('if (TER_HAS_WET && landClearanceM > -0.08 && landClearanceM < 2.25)');
      expect(wgsl).toContain('if (TER_HAS_WET && landClearanceM > -0.08 && landClearanceM < 1.95)');
    }

    // 2. Exact mathematical equivalence of terrainParentMatUv across all 4 quadrants and [0, 1]^2.
    const minUv = 0.5 / 65;
    const maxUv = 64.5 / 65;
    let maxErr = 0;
    for (let subS = 0; subS <= 1; subS++) {
      for (let subU = 0; subU <= 1; subU++) {
        for (let ix = 0; ix <= 32; ix++) {
          const ax = ix / 32;
          for (let iy = 0; iy <= 32; iy++) {
            const ay = iy / 32;
            const matU = Math.min(maxUv, Math.max(minUv, (ax * 64 + 0.5) / 65));
            const matV = Math.min(maxUv, Math.max(minUv, (ay * 64 + 0.5) / 65));
            const refU = Math.min(
              maxUv,
              Math.max(minUv, ((subS * 0.5 + ax * 0.5) * 64 + 0.5) / 65),
            );
            const refV = Math.min(
              maxUv,
              Math.max(minUv, ((subU * 0.5 + ay * 0.5) * 64 + 0.5) / 65),
            );
            const fastU = matU * 0.5 + (subS * 32 + 0.25) / 65;
            const fastV = matV * 0.5 + (subU * 32 + 0.25) / 65;
            maxErr = Math.max(maxErr, Math.abs(fastU - refU), Math.abs(fastV - refV));
          }
        }
      }
    }
    expect(maxErr).toBeLessThan(1e-12);

    // 3. Fragment TER_HAS_WATER/TER_HAS_WET specialization & 3D flying bucket promotion.
    const ring = debugRing();
    const fragSpecs: Array<{
      label?: string;
      entryPoint?: string;
      constants?: Record<string, number>;
    }> = [];
    const drawnPipelines: Array<{
      label?: string;
      entryPoint?: string;
      constants?: Record<string, number>;
    }> = [];
    let currentPipe:
      | { label?: string; entryPoint?: string; constants?: Record<string, number> }
      | undefined;
    const passEnc = {
      setViewport() {},
      setPipeline(p: GPURenderPipeline) {
        currentPipe = p as unknown as {
          label?: string;
          entryPoint?: string;
          constants?: Record<string, number>;
        };
      },
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed() {
        if (currentPipe) drawnPipelines.push(currentPipe);
      },
      end() {},
    } as unknown as GPURenderPassEncoder;
    const device = {
      features: new Set(['shader-f16']),
      limits: { maxTextureArrayLayers: 256 },
      createShaderModule: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createSampler: () => ({}),
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      queue: { writeBuffer() {}, writeTexture() {} },
      createRenderPipelineAsync: (desc: {
        label?: string;
        fragment?: { entryPoint?: string; constants?: Record<string, number> };
      }) => {
        if (desc.fragment?.constants) {
          fragSpecs.push({
            label: desc.label,
            entryPoint: desc.fragment.entryPoint,
            constants: desc.fragment.constants,
          });
        }
        return Promise.resolve({
          label: desc.label ?? 'unknown',
          entryPoint: desc.fragment?.entryPoint,
          constants: desc.fragment?.constants,
        } as unknown as GPURenderPipeline);
      },
    } as unknown as GPUDevice;

    const pass = new TerrainPass({
      ringKey: 'dry-fly',
      initialQuality: 'high',
      surfaces: true,
      frustumCull: false,
      surfaceAutoStream: false,
    });
    await pass.init(device, ring);

    const makeDryTile = (level: number, ts: number, tu: number, h: number) => ({
      key: { level, ts, tu },
      ringKey: 'dry-fly',
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(h),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
      minH: h,
      maxH: h,
    });

    // Preload dry tiles covering (0, 0) across levels 0..4 so both 210 m and 420 m LODs resolve.
    for (let level = 0; level <= 4; level++) {
      pass.preloadTile(makeDryTile(level, 0, 0, 20));
    }
    const mkCtx = (camH: number, seq: number): FrameContext =>
      ({
        encoder: { beginRenderPass: () => passEnc, copyTextureToTexture() {} },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: {
          ...emptyViewState(),
          ts0: 0,
          s: 16,
          u: 16,
          h: camH,
          yaw: 0,
          pitch: -0.2,
          fovRad: 1.2,
        },
        origin: { absS: 16, u: 16, h: camH },
        ring,
        timeS: seq,
        quality: 'high',
        width: 1920,
        height: 1080,
        frameSeq: seq,
        prepassRan: true,
      }) as unknown as FrameContext;

    // Warm lazy prepass/equal baseline so Flying encode exercises terrain.surfaces.ring.equal (#6555).
    pass.encode(mkCtx(210, 0));
    await pass.waitForPendingPipelines();
    fragSpecs.length = 0;

    // Flying at h = 210 m (190 m above h = 20 m tile) lands in RING_NEAR ([164, 228) m): TER_HAS_FINE=0, TER_HAS_WATER=0.
    pass.encode(mkCtx(210, 1));
    await pass.waitForPendingPipelines();
    const ringSpec = fragSpecs.find((c) => c.label === 'terrain.surfaces.ring.equal');
    expect(ringSpec?.constants).toMatchObject({
      TER_HAS_FINE: 0,
      TER_HAS_TRIPLANAR: 0,
      TER_HAS_WATER: 0,
      TER_HAS_WET: 0,
    });

    // Flying at h = 420 m (400 m above h = 20 m tile) promotes every tile straight to fsSurfacesFar
    // with WATER=0, WET=0, MAX_2_LAYERS=1 and no unreferenced TER_HAS_AO (#4722, #5074).
    pass.encode(mkCtx(420, 2));
    await pass.waitForPendingPipelines();
    drawnPipelines.length = 0;
    pass.encode(mkCtx(420, 3));
    expect(drawnPipelines.length).toBeGreaterThan(0);
    for (const p of drawnPipelines) {
      expect(p.entryPoint).toBe('fsSurfacesFar');
      expect(p.constants).toMatchObject({
        TER_HAS_WATER: 0,
        TER_HAS_WET: 0,
        TER_MAX_2_LAYERS: 1,
      });
      expect(p.constants).not.toHaveProperty('TER_HAS_AO');
    }

    pass.destroy();
  });

  it('tracks SeasonLook snow threshold and TER_HAS_SNOW buckets with zero tile re-uploads (#5210)', async () => {
    for (const f16 of [false, true]) {
      const wgsl = buildTerrainShaderWgsl(f16);
      expect(wgsl).toContain('fn seasonSnowLineM(');
      expect(wgsl).toContain('fn seasonSnowOnFlat(');
      expect(wgsl).toContain('fn seasonDryTint(');
      expect(wgsl).toContain('fn surfaceApplyDryGrass(');
    }

    const { device: baseDevice } = makeMockDevice();
    let textureUploads = 0;
    const createdPipelines: Array<{ label?: string; constants?: Record<string, number> }> = [];
    const device = {
      ...baseDevice,
      queue: {
        ...baseDevice.queue,
        writeTexture(...args: Parameters<GPUQueue['writeTexture']>) {
          textureUploads++;
          return baseDevice.queue.writeTexture(...args);
        },
      },
      createRenderPipelineAsync(desc: GPURenderPipelineDescriptor) {
        createdPipelines.push({
          label: desc.label,
          constants: desc.fragment?.constants,
        });
        return Promise.resolve({ label: desc.label } as unknown as GPURenderPipeline);
      },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = new TerrainPass({
      ringKey: 'season-ring',
      initialQuality: 'high',
      surfaces: true,
      frustumCull: false,
      surfaceAutoStream: false,
    });
    await pass.init(device, ring);

    // Low flat tile (maxH = 20 m): below neutral snow threshold (province snowLineM - 90).
    const hN = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
    const mN = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
    const makeFlatTile = (level: number, ts: number, tu: number, h: number) => ({
      key: { level, ts, tu },
      ringKey: 'season-ring',
      heights: new Float32Array(hN).fill(h),
      material: new Uint8Array(mN).fill(2),
      minH: h,
      maxH: h,
    });
    for (let level = 0; level <= 4; level++) {
      pass.preloadTile(makeFlatTile(level, 0, 0, 20));
    }

    const passEnc = {
      setPipeline() {},
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed() {},
      end() {},
    };
    const mkCtx = (seq: number): FrameContext =>
      ({
        encoder: { beginRenderPass: () => passEnc, copyTextureToTexture() {} },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: {
          ...emptyViewState(),
          ts0: 0,
          s: 16,
          u: 16,
          h: 45,
          yaw: 0,
          pitch: -0.3,
          fovRad: 1.2,
        },
        origin: { absS: 16, u: 16, h: 45 },
        ring,
        timeS: seq,
        quality: 'high',
        width: 1920,
        height: 1080,
        frameSeq: seq,
        prepassRan: false,
      }) as unknown as FrameContext;

    // 1. Neutral season: snow threshold equals baseSnowLine - 90 and low-altitude tile has TER_HAS_SNOW = 0.
    createdPipelines.length = 0;
    const baseSnowLine = pass.effectiveSnowLineM;
    expect(pass.snowAltitudeThresholdM).toBe(baseSnowLine - 90);
    pass.encode(mkCtx(1));
    await pass.waitForPendingPipelines();
    const neutralUploads = textureUploads;
    const neutralSurfPipes = createdPipelines.filter((p) =>
      p.label?.startsWith('terrain.surfaces'),
    );
    expect(neutralSurfPipes.length).toBeGreaterThan(0);
    for (const p of neutralSurfPipes) {
      expect(p.constants?.TER_HAS_SNOW).toBe(0);
    }

    // 2. Deep winter via prepareFrameUniforms: threshold drops and lying snow enables TER_HAS_SNOW = 1
    //    without re-uploading any terrain tiles.
    createdPipelines.length = 0;
    const winter: SeasonLook = {
      ...NEUTRAL_SEASON_LOOK,
      leaf: 0.05,
      snow: 0.9,
      snowLineShiftM: -350,
    };
    pass.prepareFrameUniforms(ring, emptyViewState(), 2, 'high', {
      season: winter,
    } as unknown as Parameters<TerrainPass['prepareFrameUniforms']>[4]);
    expect(pass.effectiveSnowLineM).toBe(baseSnowLine - 350);
    expect(pass.snowAltitudeThresholdM).toBe(baseSnowLine - 440);
    pass.encode(mkCtx(2));
    await pass.waitForPendingPipelines();
    expect(textureUploads).toBe(neutralUploads);
    const winterSurfPipes = createdPipelines.filter((p) => p.label?.startsWith('terrain.surfaces'));
    expect(winterSurfPipes.some((p) => p.constants?.TER_HAS_SNOW === 1)).toBe(true);

    // 3. Lowering snow line alone (snow = 0, shift = -(baseSnowLine + 20)) still activates TER_HAS_SNOW = 1
    //    for the h = 20 m tile with zero tile uploads.
    createdPipelines.length = 0;
    pass.setSeasonLook({ ...NEUTRAL_SEASON_LOOK, snowLineShiftM: -(baseSnowLine + 20) });
    expect(pass.snowAltitudeThresholdM).toBe(-110);
    pass.encode(mkCtx(3));
    await pass.waitForPendingPipelines();
    expect(textureUploads).toBe(neutralUploads);

    // 4. Dry summer + null reset restore neutral snow line with zero tile uploads.
    pass.setSeasonLook({ ...NEUTRAL_SEASON_LOOK, dry: 1.0, snowLineShiftM: 250 });
    expect(pass.effectiveSnowLineM).toBe(baseSnowLine + 250);
    pass.encode(mkCtx(4));
    pass.setSeasonLook(null);
    expect(pass.effectiveSnowLineM).toBe(baseSnowLine);
    expect(pass.snowAltitudeThresholdM).toBe(baseSnowLine - 90);
    pass.encode(mkCtx(5));
    expect(textureUploads).toBe(neutralUploads);

    pass.destroy();
  });

  it('specializes TER_HAS_RIM_FACE, TER_HAS_NEAR_SHADOW, TER_HAS_FAR_OCEAN_REFL, and TER_HAS_MAT_FOOTPRINT by bucket (#5376)', async () => {
    expect(buildM1SpecConstants(0)).toMatchObject({
      TER_HAS_RIM_FACE: 0,
      TER_HAS_FAR_OCEAN_REFL: 1,
      TER_HAS_MAT_FOOTPRINT: 1,
    });
    expect(buildM1SpecConstants(128).TER_HAS_RIM_FACE).toBe(1);
    expect(buildSurfSpecConstants(0)).toMatchObject({
      TER_HAS_RIM_FACE: 0,
      TER_HAS_NEAR_SHADOW: 0,
      TER_HAS_FAR_OCEAN_REFL: 0,
      TER_HAS_MAT_FOOTPRINT: 1,
    });
    expect(buildSurfSpecConstants(16384 | 32768)).toMatchObject({
      TER_HAS_RIM_FACE: 1,
      TER_HAS_NEAR_SHADOW: 1,
      TER_HAS_FAR_OCEAN_REFL: 0,
      TER_HAS_MAT_FOOTPRINT: 1,
    });
    expect(buildSurfFarSpecConstants(0)).toMatchObject({
      TER_HAS_RIM_FACE: 0,
      TER_HAS_FAR_OCEAN_REFL: 1,
      TER_HAS_MAT_FOOTPRINT: 0,
    });
    expect(buildSurfFarSpecConstants(1024).TER_HAS_RIM_FACE).toBe(1);

    const createdPipelines: Array<{
      label: string | undefined;
      constants: Record<string, number> | undefined;
    }> = [];
    const { device: baseDevice } = makeMockDevice();
    const device = {
      ...baseDevice,
      createRenderPipelineAsync(desc: {
        label?: string;
        fragment?: { constants?: Record<string, number> };
      }) {
        createdPipelines.push({
          label: desc.label,
          constants: desc.fragment?.constants,
        });
        return Promise.resolve({ label: desc.label } as unknown as GPURenderPipeline);
      },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = new TerrainPass({
      ringKey: 'hillclimb-spec-ring',
      initialQuality: 'high',
      surfaces: true,
      frustumCull: false,
      surfaceAutoStream: false,
    });
    await pass.init(device, ring);

    const hN = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
    const mN = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
    const makeFlatTile = (level: number, ts: number, tu: number, h = 20) => ({
      key: { level, ts, tu },
      ringKey: 'hillclimb-spec-ring',
      heights: new Float32Array(hN).fill(h),
      material: new Uint8Array(mN).fill(2),
      minH: h,
      maxH: h,
    });

    // Interior camera (far from +/-widthM/2 rim): preload near, ring, mid, and far tiles.
    for (let level = 0; level <= 4; level++) {
      pass.preloadTile(makeFlatTile(level, 0, 0));
      pass.preloadTile(makeFlatTile(level, 1, 0));
    }
    const passEnc = {
      setPipeline() {},
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed() {},
      end() {},
    };
    const mkCtx = (seq: number, u: number): FrameContext =>
      ({
        encoder: { beginRenderPass: () => passEnc, copyTextureToTexture() {} },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: {
          ...emptyViewState(),
          ts0: 0,
          s: 16,
          u,
          h: 45,
          yaw: 0,
          pitch: -0.3,
          fovRad: 1.2,
        },
        origin: { absS: 16, u, h: 45 },
        ring,
        timeS: seq,
        quality: 'high',
        width: 1920,
        height: 1080,
        frameSeq: seq,
        prepassRan: false,
      }) as unknown as FrameContext;

    createdPipelines.length = 0;
    pass.encode(mkCtx(1, 16));
    await pass.waitForPendingPipelines();

    const nearSurf = createdPipelines.find((p) => p.label === 'terrain.surfaces');
    const ringSurf = createdPipelines.find((p) => p.label === 'terrain.surfaces.ring');
    const midSurf = createdPipelines.find((p) => p.label === 'terrain.surfaces.mid');
    const farSurf = createdPipelines.find((p) => p.label === 'terrain.surfaces.far');
    expect(nearSurf?.constants).toMatchObject({
      TER_HAS_RIM_FACE: 0,
      TER_HAS_NEAR_SHADOW: 1,
      TER_HAS_FAR_OCEAN_REFL: 0,
      TER_HAS_MAT_FOOTPRINT: 1,
    });
    if (ringSurf) {
      expect(ringSurf.constants).toMatchObject({
        TER_HAS_RIM_FACE: 0,
        TER_HAS_NEAR_SHADOW: 0,
        TER_HAS_FAR_OCEAN_REFL: 0,
        TER_HAS_MAT_FOOTPRINT: 1,
      });
    }
    if (midSurf) {
      expect(midSurf.constants).toMatchObject({
        TER_HAS_RIM_FACE: 0,
        TER_HAS_NEAR_SHADOW: 0,
        TER_HAS_FAR_OCEAN_REFL: 0,
        TER_HAS_MAT_FOOTPRINT: 1,
      });
    }
    if (farSurf) {
      expect(farSurf.constants).toMatchObject({
        TER_HAS_RIM_FACE: 0,
        TER_HAS_FAR_OCEAN_REFL: 1,
        TER_HAS_MAT_FOOTPRINT: 0,
      });
    }

    // Fresh pass positioned on the north rim with rim-touching tiles enables TER_HAS_RIM_FACE = 1.
    const passRim = new TerrainPass({
      ringKey: 'hillclimb-rim-ring',
      initialQuality: 'high',
      surfaces: true,
      frustumCull: false,
      surfaceAutoStream: false,
    });
    await passRim.init(device, ring);
    const rimCamU = ring.widthM * 0.5 - 32;
    const rimSel = selectTiles({
      ring,
      cam: { ts0: 0, s: 16, u: rimCamU, h: 45 },
      yaw: 0,
      pitch: -0.3,
      fovRad: 1.2,
      aspect: 16 / 9,
      viewportHeight: 1080,
      quality: 'high',
      refH: 20,
      frustumCull: false,
      maxTiles: 32,
    });
    for (const s of rimSel) {
      passRim.preloadTile({
        ...makeFlatTile(s.key.level, s.key.ts, s.key.tu),
        ringKey: 'hillclimb-rim-ring',
      });
    }
    createdPipelines.length = 0;
    passRim.encode(mkCtx(1, rimCamU));
    await passRim.waitForPendingPipelines();
    expect(createdPipelines.some((p) => p.constants?.TER_HAS_RIM_FACE === 1)).toBe(true);

    passRim.destroy();
    pass.destroy();
  });

  it('routes 3-tier LOD index buffers (65x65 / 33x33 / 17x17) and low-quality specialization paths (#6147)', async () => {
    expect(buildM1SpecConstants(256)).toMatchObject({
      TER_HAS_MAT_FOOTPRINT: 0,
      TER_HAS_SMOOTH_SLOPE: 0,
      TER_LOW_QUALITY: 1,
    });
    expect(buildSurfSpecConstants(65536 | 64)).toMatchObject({
      TER_HAS_TRIPLANAR: 0,
      TER_HAS_MAT_FOOTPRINT: 0,
      TER_HAS_SMOOTH_SLOPE: 0,
      TER_LOW_QUALITY: 1,
    });
    expect(buildSurfFarSpecConstants(2048)).toMatchObject({
      TER_HAS_MAT_FOOTPRINT: 0,
      TER_HAS_SMOOTH_SLOPE: 0,
      TER_LOW_QUALITY: 1,
    });

    const drawCounts: Array<{ label: string; indexCount: number; instanceCount: number }> = [];
    const createdPipelines: Array<{
      label: string | undefined;
      entryPoint: string | undefined;
      constants: Record<string, number> | undefined;
    }> = [];
    const { device: baseDevice } = makeMockDevice();
    const device = {
      ...baseDevice,
      createRenderPipelineAsync(desc: {
        label?: string;
        fragment?: { entryPoint?: string; constants?: Record<string, number> };
      }) {
        createdPipelines.push({
          label: desc.label,
          entryPoint: desc.fragment?.entryPoint,
          constants: desc.fragment?.constants,
        });
        return Promise.resolve({
          label: desc.label,
          __mockLabel: desc.label,
        } as unknown as GPURenderPipeline);
      },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = new TerrainPass({
      ringKey: 'lod-3tier-ring',
      initialQuality: 'low',
      surfaces: true,
      frustumCull: false,
      surfaceAutoStream: false,
    });
    await pass.init(device, ring);

    const hN = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
    const mN = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
    const makeTile = (level: number, ts: number, tu: number) => ({
      key: { level, ts, tu },
      ringKey: 'lod-3tier-ring',
      heights: new Float32Array(hN).fill(20),
      material: new Uint8Array(mN).fill(2),
      minH: 20,
      maxH: 20,
    });

    for (let level = 0; level <= 8; level++) {
      pass.preloadTile(makeTile(level, 0, 0));
      pass.preloadTile(makeTile(level, 1, 0));
    }

    let currentLabel = 'unknown';
    const passEnc = {
      setPipeline(p: { label?: string }) {
        currentLabel = p.label ?? 'unknown';
      },
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed(indexCount: number, instanceCount: number) {
        drawCounts.push({ label: currentLabel, indexCount, instanceCount });
      },
      end() {},
    };
    const mkCtx = (seq: number, quality: 'low' | 'high'): FrameContext =>
      ({
        encoder: { beginRenderPass: () => passEnc, copyTextureToTexture() {} },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: {
          ...emptyViewState(),
          ts0: 0,
          s: 16,
          u: 16,
          h: 45,
          yaw: 0,
          pitch: -0.3,
          fovRad: 1.2,
        },
        origin: { absS: 16, u: 16, h: 45 },
        ring,
        timeS: seq,
        quality,
        width: 1367,
        height: 854,
        frameSeq: seq,
        prepassRan: false,
      }) as unknown as FrameContext;

    // Warm up pipelines + render low-quality frame: expects all 3 mesh tiers and fsSurfacesFar on mid.
    createdPipelines.length = 0;
    pass.encode(mkCtx(1, 'low'));
    await pass.waitForPendingPipelines();
    drawCounts.length = 0;
    pass.encode(mkCtx(2, 'low'));

    expect(drawCounts.some((d) => d.indexCount === 26_112)).toBe(true);
    expect(drawCounts.some((d) => d.indexCount === 6_912)).toBe(true);
    expect(drawCounts.some((d) => d.indexCount === 1_920)).toBe(true);

    const lowNear = createdPipelines.find((p) => p.label === 'terrain.surfaces');
    expect(lowNear?.constants).toMatchObject({
      TER_HAS_TRIPLANAR: 0,
      TER_HAS_MAT_FOOTPRINT: 0,
      TER_HAS_SMOOTH_SLOPE: 0,
      TER_LOW_QUALITY: 1,
    });
    const lowMid = createdPipelines.find((p) => p.label === 'terrain.surfaces.mid');
    if (lowMid) {
      expect(lowMid.entryPoint).toBe('fs');
      expect(lowMid.constants).toMatchObject({
        TER_HAS_MAT_FOOTPRINT: 0,
        TER_HAS_SMOOTH_SLOPE: 0,
        TER_HAS_GEOLOGY: 0,
        TER_LOW_QUALITY: 1,
      });
    }

    // Switch to high quality: level 5+ still draws 17x17 (1,920) while mid keeps fs + smooth slope.
    createdPipelines.length = 0;
    pass.encode(mkCtx(3, 'high'));
    await pass.waitForPendingPipelines();
    drawCounts.length = 0;
    pass.encode(mkCtx(4, 'high'));

    expect(drawCounts.some((d) => d.indexCount === 26_112)).toBe(true);
    expect(drawCounts.some((d) => d.indexCount === 6_912)).toBe(true);
    expect(drawCounts.some((d) => d.indexCount === 1_920)).toBe(true);
    const highNear = createdPipelines.find((p) => p.label === 'terrain.surfaces');
    expect(highNear?.constants).toMatchObject({
      TER_HAS_MAT_FOOTPRINT: 1,
      TER_HAS_SMOOTH_SLOPE: 1,
      TER_LOW_QUALITY: 0,
    });
    const highMid = createdPipelines.find((p) => p.label === 'terrain.surfaces.mid');
    if (highMid) {
      expect(highMid.entryPoint).toBe('fs');
      expect(highMid.constants).toMatchObject({
        TER_HAS_MAT_FOOTPRINT: 1,
        TER_HAS_SMOOTH_SLOPE: 0,
        TER_LOW_QUALITY: 0,
      });
    }

    pass.destroy();
  });

  it('classifies Option B window spans cleanly, culls pure-window tiles, and keeps pure-land tiles on lean prepass + Early-Z (#6263)', async () => {
    // 20,480 m banded cylinder with 3 band pairs: window span in each 6,826.67 m period is [0.5125, 0.9875].
    const bandPairs = 3;
    const C = 20_480;
    const bandPerM = bandPairs / C;
    expect(classifyOptionBWindowTile(-1000, 1000, bandPairs, 1707 / C, bandPerM)).toBe(0);
    // Tile strictly inside window period [0.5125, 0.9875] -> class 2 (pure window cull).
    expect(classifyOptionBWindowTile(-500, 500, bandPairs, 5000 / C, bandPerM)).toBe(2);
    // Negative relative span crossing 0.9875 boundary -> class 1 (straddles).
    expect(classifyOptionBWindowTile(-600, 200, bandPairs, 6750 / C, bandPerM)).toBe(1);
    // Negative-k window strictly inside [-0.4875, -0.0125] -> class 2.
    expect(classifyOptionBWindowTile(-250, 250, bandPairs, -1500 / C, bandPerM)).toBe(2);

    const bandedRing = {
      ...debugRing(),
      circumferenceM: C,
      radiusM: C / (2 * Math.PI),
      widthM: 32_000,
      rimWallHeightM: C / (2 * Math.PI),
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const { device } = makeMockDevice();
    const specPipelines: Array<{
      vertexEntry?: string;
      entryPoint?: string;
      constants?: Record<string, number>;
      vertexConstants?: Record<string, number>;
    }> = [];
    const origCreatePipe = device.createRenderPipelineAsync.bind(device);
    (
      device as unknown as { createRenderPipelineAsync: typeof origCreatePipe }
    ).createRenderPipelineAsync = async (desc) => {
      specPipelines.push({
        vertexEntry: desc.vertex?.entryPoint,
        entryPoint: desc.fragment?.entryPoint,
        constants: desc.fragment?.constants as Record<string, number> | undefined,
        vertexConstants: desc.vertex?.constants as Record<string, number> | undefined,
      });
      return origCreatePipe(desc);
    };
    const pass = new TerrainPass({
      ringKey: 'banded-6263',
      initialQuality: 'high',
      detail: false,
      surfaces: true,
      frustumCull: true,
      surfaceAutoStream: false,
    });
    await pass.init(device, bandedRing);

    const cam = { ts0: 26, s: 43, u: -2000, h: 120 };
    const selected = selectTiles({
      ring: bandedRing,
      cam,
      yaw: Math.PI * 0.5,
      pitch: 0.06,
      fovRad: 0.882,
      aspect: 16 / 9,
      viewportHeight: 1440,
      quality: 'high',
      refH: 20,
      frustumCull: true,
      maxTiles: 512,
    });
    for (const s of selected) {
      pass.preloadTile(generateSyntheticTile(bandedRing, 'banded-6263', s.key));
    }

    let drawnInstances = 0;
    const preDraws: Array<{ indexCount: number; instanceCount: number }> = [];
    const colorDraws: Array<{ indexCount: number; instanceCount: number }> = [];
    const makeEnc = (out: Array<{ indexCount: number; instanceCount: number }>) =>
      ({
        setPipeline() {},
        setBindGroup() {},
        setVertexBuffer() {},
        setIndexBuffer() {},
        drawIndexed(indexCount: number, instanceCount = 1) {
          out.push({ indexCount, instanceCount });
          drawnInstances += instanceCount;
        },
        end() {},
      }) as unknown as GPURenderPassEncoder;

    const ctx = {
      encoder: {
        beginRenderPass: () => makeEnc(colorDraws),
        copyTextureToTexture() {},
      },
      colorView: {},
      depthView: {},
      frameUniforms: {},
      view: {
        ...emptyViewState(),
        ts0: cam.ts0,
        s: cam.s,
        u: cam.u,
        h: cam.h,
        yaw: Math.PI * 0.5,
        pitch: 0.06,
        fovRad: 0.882,
      },
      origin: { absS: 1707, u: cam.u, h: 0 },
      ring: bandedRing,
      timeS: 1,
      quality: 'high',
      width: 2560,
      height: 1440,
      frameSeq: 1,
      prepassRan: true,
    } as unknown as FrameContext;

    pass.prepass(ctx, makeEnc(preDraws));
    await pass.waitForPendingPipelines();
    preDraws.length = 0;
    colorDraws.length = 0;
    drawnInstances = 0;

    pass.prepass({ ...ctx, frameSeq: 2 } as unknown as FrameContext, makeEnc(preDraws));
    pass.encode({ ...ctx, frameSeq: 2 } as unknown as FrameContext);

    // Pure-window tiles strictly inside (0.5125, 0.9875) were culled before drawIndexed.
    const totalPreInstances = preDraws.reduce((acc, d) => acc + d.instanceCount, 0);
    const totalColorInstances = colorDraws.reduce((acc, d) => acc + d.instanceCount, 0);
    expect(totalPreInstances).toBe(totalColorInstances);
    expect(totalColorInstances).toBeGreaterThan(0);
    expect(totalColorInstances).toBeLessThan(selected.length);
    expect(drawnInstances).toBe(totalPreInstances + totalColorInstances);

    // Solid near/far tiles use Lean prepass (0 window cutout) & Early-Z color, while high-quality
    // L3 switches to 33x33 (6,912 indices) and L4+ switches to 17x17 (1,920 indices).
    expect(specPipelines.some((p) => p.entryPoint === 'fsPrepassLean')).toBe(true);
    expect(specPipelines.some((p) => p.entryPoint === 'fsPrepassFarLean')).toBe(true);
    expect(
      specPipelines.some(
        (p) => p.entryPoint === 'fsPrepassFar' && p.constants?.TER_HAS_WINDOW_CUTOUT === 1,
      ),
    ).toBe(true);
    expect(
      specPipelines.some(
        (p) => p.entryPoint === 'fsSurfacesFar' && p.constants?.TER_HAS_WINDOW_CUTOUT === 0,
      ),
    ).toBe(true);
    expect(colorDraws.some((d) => d.indexCount === 6_912)).toBe(true);
    expect(colorDraws.some((d) => d.indexCount === 1_920)).toBe(true);

    pass.destroy();
  });

  it('emits 1D-edge height fast-paths, low-quality canopy grad cutoff, and early fsSurfacesFar window discard (#6263)', () => {
    const wgsl = buildTerrainShaderWgsl(false);
    expect(wgsl).toContain('if (by == 0.0)');
    expect(wgsl).toContain('if (bx == 0.0)');
    expect(wgsl).toContain('if (v == 0.0)');
    expect(wgsl).toContain('if (u == 0.0)');
    expect(wgsl).toContain('bumpFade = sm_f(1.0 - smoothstep(700.0, 1200.0, d));');
    const farAnchorIdx = wgsl.indexOf('fn fsSurfacesFar(in: VOut) -> @location(0) vec4<f32> {');
    const fsAnchorIdx = wgsl.indexOf('fn fs(in: VOut) -> @location(0) vec4<f32> {');
    const fsSection = wgsl.slice(fsAnchorIdx, farAnchorIdx);
    const fsDiscardIdx = fsSection.indexOf('if (TER_HAS_WINDOW_CUTOUT && terrain.detail.z > 0.0)');
    expect(fsDiscardIdx).toBeGreaterThan(fsSection.indexOf('if (TER_HAS_TRIPLANAR)'));
    expect(fsDiscardIdx).toBeLessThan(fsSection.indexOf('evaluateTerrainSurfaceGrad('));
    const farSection = wgsl.slice(farAnchorIdx);
    const farDiscardIdx = farSection.indexOf(
      'if (TER_HAS_WINDOW_CUTOUT && terrain.detail.z > 0.0)',
    );
    const farEvalIdx = farSection.indexOf('evaluateTerrainSurfaceFar(');
    expect(farDiscardIdx).toBeGreaterThan(-1);
    expect(farDiscardIdx).toBeLessThan(farEvalIdx);
  });

  it('uses L2 coarse (33x33) on capped cylinders and L3 far-coarse (17x17) on low while keeping open rings full-res at L2 (#6263)', async () => {
    const { device } = makeMockDevice();
    const C = 20_480;
    const hN = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
    const mN = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
    const runDraws = async (ends: 'caps' | undefined, quality: 'low' | 'high') => {
      const ring = {
        ...debugRing(),
        circumferenceM: C,
        radiusM: C / (2 * Math.PI),
        widthM: 32_000,
        rimWallHeightM: C / (2 * Math.PI),
        ends,
        bands: 0,
      };
      const ringKey = `coarse-${ends}-${quality}`;
      const pass = new TerrainPass({
        ringKey,
        initialQuality: quality,
        detail: false,
        surfaces: true,
        frustumCull: true,
        surfaceAutoStream: false,
      });
      await pass.init(device, ring);
      const cam = { ts0: 26, s: 43, u: -2000, h: 280 };
      const selected = selectTiles({
        ring,
        cam,
        yaw: Math.PI * 0.5,
        pitch: 0.02,
        fovRad: 0.882,
        aspect: 16 / 9,
        viewportHeight: quality === 'high' ? 1440 : 810,
        quality,
        refH: 20,
        frustumCull: true,
        maxTiles: 160,
      });
      for (const s of selected) {
        pass.preloadTile({
          key: s.key,
          ringKey,
          heights: new Float32Array(hN).fill(20),
          material: new Uint8Array(mN).fill(2),
          minH: 20,
          maxH: 20,
        });
      }
      const draws: Array<{ indexCount: number; instanceCount: number }> = [];
      const makeEnc = () =>
        ({
          setPipeline() {},
          setBindGroup() {},
          setVertexBuffer() {},
          setIndexBuffer() {},
          drawIndexed(indexCount: number, instanceCount = 1) {
            draws.push({ indexCount, instanceCount });
          },
          end() {},
        }) as unknown as GPURenderPassEncoder;
      const ctx = {
        encoder: { beginRenderPass: makeEnc, copyTextureToTexture() {} },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: {
          ...emptyViewState(),
          ts0: cam.ts0,
          s: cam.s,
          u: cam.u,
          h: cam.h,
          yaw: Math.PI * 0.5,
          pitch: 0.02,
          fovRad: 0.882,
        },
        origin: { absS: 1707, u: cam.u, h: 0 },
        ring,
        timeS: 1,
        quality,
        width: quality === 'high' ? 2560 : 1440,
        height: quality === 'high' ? 1440 : 810,
        frameSeq: 1,
        prepassRan: true,
      } as unknown as FrameContext;
      pass.prepass(ctx, makeEnc());
      pass.encode(ctx);
      await pass.waitForPendingPipelines();
      draws.length = 0;
      const ctx2 = { ...ctx, frameSeq: 2 } as unknown as FrameContext;
      pass.prepass(ctx2, makeEnc());
      pass.encode(ctx2);
      pass.destroy();
      return { draws, selected };
    };

    // Closed cylinder: L2 switches to 33x33 (6,912) even on high; L3 switches to 17x17 (1,920)
    // on low; open ring on high retains 65x65 (26,112) through L2.
    const capsHigh = await runDraws('caps', 'high');
    expect(capsHigh.selected.some((s) => s.key.level === 2)).toBe(true);
    expect(capsHigh.draws.map((d) => d.indexCount)).toContain(6_912);

    const capsLow = await runDraws('caps', 'low');
    expect(capsLow.selected.some((s) => s.key.level === 2)).toBe(true);
    expect(capsLow.selected.some((s) => s.key.level >= 3)).toBe(true);
    expect(capsLow.draws.some((d) => d.indexCount === 6_912)).toBe(true);
    expect(capsLow.draws.some((d) => d.indexCount === 1_920)).toBe(true);

    const openHigh = await runDraws(undefined, 'high');
    const l2OpenCount = openHigh.selected.filter((s) => s.key.level === 2).length;
    expect(l2OpenCount).toBeGreaterThan(0);
    // Color pass (second half of total draws when all prepass+color run) plus prepass both use
    // 26,112 on L0..L2 for open high vs L0..L1 for caps high.
    const sum26k = (d: Array<{ indexCount: number; instanceCount: number }>) =>
      d.filter((x) => x.indexCount === 26_112).reduce((acc, x) => acc + x.instanceCount, 0);
    expect(sum26k(openHigh.draws)).toBeGreaterThan(sum26k(capsHigh.draws));
  });

  it('compiles only fsM1 during init(), defers rim-edge until near rim, and keeps greater depth when prepass skips (#6555)', async () => {
    const ring = debugRing();
    const compiledLabels: string[] = [];
    const usedPipelines: string[] = [];
    const gates = new Map<string, () => void>();
    const device = {
      features: new Set<string>(),
      limits: { maxTextureArrayLayers: 256 },
      queue: { writeBuffer() {}, writeTexture() {} },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createSampler: () => ({}),
      createBuffer: () => ({ destroy() {} }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createBindGroup: () => ({}),
      createRenderPipelineAsync: (desc: { label?: string }) => {
        const label = desc.label ?? '';
        compiledLabels.push(label);
        if (label === 'terrain') return Promise.resolve({ label } as unknown as GPURenderPipeline);
        return new Promise<GPURenderPipeline>((resolve) => {
          gates.set(label, () => resolve({ label } as unknown as GPURenderPipeline));
        });
      },
    } as unknown as GPUDevice;

    const pass = new TerrainPass({
      ringKey: 'lazy-init',
      frustumCull: false,
      surfaceAutoStream: false,
    });
    await pass.init(device, ring);
    // Only the single fsM1 baseline pipeline compiles eagerly (no .equal, surfaces, prepass, or rim-edge).
    expect(compiledLabels).toEqual(['terrain']);

    pass.preloadTile(generateSyntheticTile(ring, 'lazy-init', { level: 0, ts: 0, tu: 0 }));
    const rpEnc = {
      setPipeline: (p: { label?: string }) => usedPipelines.push(p.label ?? ''),
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      drawIndexed() {},
      end() {},
    } as unknown as GPURenderPassEncoder;
    const mkCtx = (seq: number, u: number, prepassRan: boolean): FrameContext =>
      ({
        device,
        encoder: { beginRenderPass: () => rpEnc, copyTextureToTexture() {} },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: { ...emptyViewState(), ts0: 0, s: 16, u, h: 12, yaw: 0, pitch: -0.2, fovRad: 1.2 },
        origin: { absS: 16, u, h: 12 },
        ring,
        timeS: 1,
        quality: 'high',
        width: 1280,
        height: 720,
        frameSeq: seq,
        prepassRan,
      }) as unknown as FrameContext;

    // Frame 1: prepass() skips while lazy prepass compiles; even if terrain.equal resolves early
    // on the same frame, encode() MUST stay on greater-depth `terrain` because prepass did not draw.
    pass.prepass(mkCtx(1, 0, false), rpEnc);
    expect(compiledLabels).toContain('terrain.prepass');
    expect(compiledLabels).toContain('terrain.equal');
    expect(compiledLabels.some((l) => l.startsWith('terrain.rim-edge'))).toBe(false);
    gates.get('terrain.equal')?.();
    gates.delete('terrain.equal');
    await Promise.resolve();
    pass.encode(mkCtx(1, 0, true));
    expect(usedPipelines).toEqual(['terrain']);

    // Flush remaining lazy prepass baselines -> Frame 2 draws with prepass + equal depth.
    for (const release of gates.values()) release();
    gates.clear();
    await pass.waitForPendingPipelines();
    usedPipelines.length = 0;
    pass.prepass(mkCtx(2, 0, false), rpEnc);
    pass.encode(mkCtx(2, 0, true));
    expect(usedPipelines).toContain('terrain.prepass');
    expect(usedPipelines).toContain('terrain.equal');
    // Moving near the rim wall triggers lazy rim-edge initialization.
    pass.encode(mkCtx(3, ring.widthM * 0.5 - 500, false));
    expect(compiledLabels.some((l) => l.startsWith('terrain.rim-edge'))).toBe(true);

    // Enabling surfaces kicks lazy surfaces baselines once without blocking.
    pass.setSurfacesEnabled(true);
    expect(compiledLabels).toContain('terrain.surfaces');
    expect(compiledLabels).toContain('terrain.surfaces.far');
    expect(compiledLabels).toContain('terrain.surfaces.equal');
    expect(compiledLabels).toContain('terrain.surfaces.far.equal');

    pass.destroy();
    for (const release of gates.values()) release();
  });
});
