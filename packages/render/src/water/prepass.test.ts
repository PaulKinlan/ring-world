import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { buildTerrainCoarseIndices, buildTerrainGridMesh } from '../terrain/mesh.ts';
import { createWaterPass, PREPASS_WATER_MAX_DIST_M, type WaterFrameContext } from './pass.ts';
import { generateSyntheticWaterTile } from './synthetic.ts';
import waterWgsl from './water.wgsl?raw';

describe('WaterPass prepass scheduling and stride-2 mid-range mesh (#794)', () => {
  it('skips prepass.waterSurface on laptop tier or when ReflectionsPass is absent, and uses stride-2 (32x32) for >= 260 m mixed tiles in prepass only', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 0x04, COPY_DST: 0x02 });

    try {
      const ring = debugRing();
      const prepassDraws: Array<{
        indexCount: number;
        instanceCount: number;
        firstInstance: number;
      }> = [];
      const litDraws: Array<{ indexCount: number; instanceCount: number; firstInstance: number }> =
        [];
      const prepassEncoder = {
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(
          (
            indexCount: number,
            instanceCount = 1,
            _firstIndex = 0,
            _baseVertex = 0,
            firstInstance = 0,
          ) => {
            prepassDraws.push({ indexCount, instanceCount, firstInstance });
          },
        ),
      } as unknown as GPURenderPassEncoder;
      const litEncoder = {
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(
          (
            indexCount: number,
            instanceCount = 1,
            _firstIndex = 0,
            _baseVertex = 0,
            firstInstance = 0,
          ) => {
            litDraws.push({ indexCount, instanceCount, firstInstance });
          },
        ),
        end: vi.fn(),
      } as unknown as GPURenderPassEncoder;

      const device = {
        limits: { maxTextureArrayLayers: 64 },
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        createTexture: vi.fn(
          () =>
            ({
              createView: () => ({}) as GPUTextureView,
              destroy: vi.fn(),
            }) as unknown as GPUTexture,
        ),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ initialQuality: 'high', cacheCapacity: 16 });
      await pass.init(device, ring);

      // Near mixed shoreline tile (ts=0, distance < 260 m) + mid-range mixed shoreline tile (ts=6 -> 384 m >= 260 m).
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'river-bend'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 6, tu: 0 }, 'river-bend'),
      );

      const mkCtx = (
        frameSeq: number,
        quality: 'low' | 'high',
        passes?: readonly { order: number; name: string }[],
      ): WaterFrameContext =>
        ({
          device,
          encoder: { beginRenderPass: vi.fn(() => litEncoder) } as unknown as GPUCommandEncoder,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          width: 1920,
          height: 1080,
          quality,
          timeS: 1,
          frameSeq,
          ring,
          origin: { absS: 0, u: 0, h: 50 },
          view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: -0.1, fovRad: 1.0 },
          ...(passes ? { passes } : {}),
        }) as unknown as WaterFrameContext;

      // 1. Laptop tier ('low') skips prepass.waterSurface even with ReflectionsPass present.
      pass.preparePrepass(
        mkCtx(1, 'low', [{ order: PASS_ORDER.reflections, name: 'reflections' }]),
      );
      expect(pass.hasPrepassWork).toBe(false);

      // 2. Hero tier ('high') with explicit pass list lacking ReflectionsPass skips prepass.waterSurface.
      pass.preparePrepass(mkCtx(2, 'high', [{ order: PASS_ORDER.terrain, name: 'terrain' }]));
      expect(pass.hasPrepassWork).toBe(false);

      // 3. Hero tier ('high') with ReflectionsPass enables prepass: near tile draws 64x64,
      //    >= 260 m mixed shoreline tile draws stride-2 32x32 in prepass, and lit still draws both 64x64.
      const fineIndexCount = buildTerrainGridMesh(64).indexCount;
      const midIndexCount = buildTerrainCoarseIndices(64, 2).length;
      const ctx3 = mkCtx(3, 'high', [{ order: PASS_ORDER.reflections, name: 'reflections' }]);
      pass.preparePrepass(ctx3);
      expect(pass.hasPrepassWork).toBe(true);

      pass.prepass(ctx3, prepassEncoder);
      expect(prepassDraws).toEqual([
        { indexCount: fineIndexCount, instanceCount: 1, firstInstance: 0 },
        { indexCount: midIndexCount, instanceCount: 1, firstInstance: 1 },
      ]);

      pass.encode(ctx3);
      expect(litDraws).toEqual([
        { indexCount: fineIndexCount, instanceCount: 2, firstInstance: 0 },
      ]);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('caps prepass.waterSurface at PREPASS_WATER_MAX_DIST_M, culls behind-camera coarse tiles, and skips terrain-occluded tiles (#1633)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 0x04, COPY_DST: 0x02 });

    try {
      const baseRing = debugRing();
      const ring = {
        ...baseRing,
        radiusM: 1_043_038,
        circumferenceM: 6_553_600,
      };
      const prepassDraws: Array<{ indexCount: number; instanceCount: number }> = [];
      const litDraws: Array<{ indexCount: number; instanceCount: number }> = [];
      const prepassEncoder = {
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn((indexCount: number, instanceCount = 1) => {
          prepassDraws.push({ indexCount, instanceCount });
        }),
      } as unknown as GPURenderPassEncoder;
      const litEncoder = {
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn((indexCount: number, instanceCount = 1) => {
          litDraws.push({ indexCount, instanceCount });
        }),
        end: vi.fn(),
      } as unknown as GPURenderPassEncoder;
      const device = {
        limits: { maxTextureArrayLayers: 64 },
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        createTexture: vi.fn(
          () =>
            ({
              createView: () => ({}) as GPUTextureView,
              destroy: vi.fn(),
            }) as unknown as GPUTexture,
        ),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({
        initialQuality: 'high',
        cacheCapacity: 16,
        farFadeStartM: 4800,
        farFadeEndM: 5520,
      });
      await pass.init(device, ring);

      // Far tile strictly beyond PREPASS_WATER_MAX_DIST_M (ts=32 -> 2048 m > 1800 m).
      const farTs = Math.ceil((PREPASS_WATER_MAX_DIST_M + 128) / 64);
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: farTs, tu: 0 }, 'stormy-sea'),
      );
      // Level-2 coarse tile (edgeM = 256 m) 100 m behind camera (previously kept by safeR=max(edgeM,192)).
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 2, ts: -2, tu: 0 }, 'stormy-sea'),
      );

      let ridgeMinH = 60;
      const terrainPass = {
        order: PASS_ORDER.terrain,
        name: 'terrain',
        terrainTileSource: {
          lookupSlot: () => ({ minH: ridgeMinH }),
        },
      };
      const reflPass = { order: PASS_ORDER.reflections, name: 'reflections' };

      const mkCtx = (frameSeq: number): WaterFrameContext =>
        ({
          device,
          encoder: { beginRenderPass: vi.fn(() => litEncoder) } as unknown as GPUCommandEncoder,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          width: 1920,
          height: 1080,
          quality: 'high',
          timeS: 1,
          frameSeq,
          ring,
          origin: { absS: 0, u: 0, h: 20 },
          view: { ts0: 0, s: 0, u: 0, h: 20, yaw: 0, pitch: 0.05, fovRad: 1.0 },
          passes: [terrainPass, reflPass],
        }) as unknown as WaterFrameContext;

      // Far tile > PREPASS_WATER_MAX_DIST_M and behind-camera L2 tile skip prepass completely;
      // terrain occlusion with ridgeMinH = 60 m hides the distant tile on lit too when occluded.
      pass.preparePrepass(mkCtx(1));
      expect(pass.hasPrepassWork).toBe(false);
      pass.encode(mkCtx(1));
      expect(litDraws).toHaveLength(0);

      // Lower valley floor (minH = -10 m) exposes the distant tile on lit only, while still skipping prepass.
      ridgeMinH = -10;
      pass.preparePrepass(mkCtx(2));
      expect(pass.hasPrepassWork).toBe(false);
      pass.encode(mkCtx(2));
      expect(litDraws).toHaveLength(1);
      expect(litDraws[0]?.instanceCount).toBe(1);

      // Add a visible near-mid tile (ts=8 -> 512 m < 1800 m): prepass runs ONLY the near tile,
      // while lit draws BOTH near + far tiles (far is coarse stride-4, near is mid/fine).
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 8, tu: 0 }, 'river-bend'),
      );
      litDraws.length = 0;
      pass.preparePrepass(mkCtx(3));
      expect(pass.hasPrepassWork).toBe(true);
      pass.prepass(mkCtx(3), prepassEncoder);
      expect(prepassDraws).toHaveLength(1);
      expect(prepassDraws[0]?.instanceCount).toBe(1);

      pass.encode(mkCtx(3));
      expect(litDraws).toHaveLength(2);
      expect(litDraws[0]?.instanceCount).toBe(1);
      expect(litDraws[1]?.instanceCount).toBe(1);

      // Underfoot tile strictly below bottom frustum plane (maxBot < 0 even at nearDist = 0) culls,
      // and finer child-level terrain slots (level 0 blocking level 2 water) still occlude cleanly.
      pass.clearTiles();
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 2, ts: 3, tu: 0 }, 'stormy-sea'),
      );
      const fineOnlyTerrainPass = {
        order: PASS_ORDER.terrain,
        name: 'terrain',
        terrainTileSource: {
          lookupSlot: (key: { level: number }) => (key.level === 0 ? { minH: 120 } : null),
        },
      };
      const mkHighCtx = (frameSeq: number): WaterFrameContext =>
        ({
          ...mkCtx(frameSeq),
          origin: { absS: 0, u: 0, h: 100 },
          view: { ts0: 0, s: 0, u: 0, h: 100, yaw: 0, pitch: 0.1, fovRad: 0.9 },
          passes: [fineOnlyTerrainPass, reflPass],
        }) as unknown as WaterFrameContext;
      pass.preparePrepass(mkHighCtx(4));
      expect(pass.hasPrepassWork).toBe(false);

      // High-altitude flight > PREPASS_WATER_MAX_DIST_M directly above wet tiles skips prepass
      // via 3D clearance while still rendering the water lit pass cleanly.
      pass.clearTiles();
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'stormy-sea'),
      );
      litDraws.length = 0;
      const mkOrbitCtx = (frameSeq: number): WaterFrameContext =>
        ({
          ...mkCtx(frameSeq),
          origin: { absS: 32, u: 32, h: 1950 },
          view: { ts0: 0, s: 32, u: 32, h: 1950, yaw: 0, pitch: -1.45, fovRad: 1.0 },
          passes: [reflPass],
        }) as unknown as WaterFrameContext;
      pass.preparePrepass(mkOrbitCtx(5));
      expect(pass.hasPrepassWork).toBe(false);
      pass.encode(mkOrbitCtx(5));
      expect(litDraws).toHaveLength(1);
      expect(litDraws[0]?.instanceCount).toBe(1);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('splits deep 100%-wet tiles into Early-Z no-discard prepass draws and promotes flat >= 260 m open water to coarse (#794)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 0x04, COPY_DST: 0x02 });

    try {
      const ring = debugRing();
      const createdDescs: GPURenderPipelineDescriptor[] = [];
      const createdPipes = new Map<GPURenderPipeline, GPURenderPipelineDescriptor>();
      const prepassCalls: Array<{
        constants: Record<string, number> | undefined;
        indexCount: number;
        instanceCount: number;
      }> = [];
      let activePipe: GPURenderPipeline | null = null;
      const prepassEncoder = {
        setPipeline: vi.fn((p: GPURenderPipeline) => {
          activePipe = p;
        }),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn((indexCount: number, instanceCount = 1) => {
          const desc = activePipe ? createdPipes.get(activePipe) : undefined;
          prepassCalls.push({
            constants: desc?.fragment?.constants as Record<string, number> | undefined,
            indexCount,
            instanceCount,
          });
        }),
      } as unknown as GPURenderPassEncoder;

      const device = {
        limits: { maxTextureArrayLayers: 64 },
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => {
          const p = { tag: desc.label } as unknown as GPURenderPipeline;
          createdDescs.push(desc);
          createdPipes.set(p, desc);
          return p;
        }),
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        createTexture: vi.fn(
          () =>
            ({
              createView: () => ({}) as GPUTextureView,
              destroy: vi.fn(),
            }) as unknown as GPUTexture,
        ),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({
        initialQuality: 'high',
        cacheCapacity: 16,
        farFadeStartM: 4800,
        farFadeEndM: 5520,
      });
      await pass.init(device, ring);

      // 1. Deep 100%-wet open sea at near range (ts=0) + >= 260 m flat sea (ts=6 -> 384 m) + mixed shoreline (ts=1).
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 6, tu: 0 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 1, tu: 0 }, 'river-bend'),
      );

      const ctx = {
        device,
        encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        width: 1920,
        height: 1080,
        quality: 'high',
        timeS: 1,
        frameSeq: 1,
        ring,
        origin: { absS: 0, u: 0, h: 12 },
        view: { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.05, fovRad: 1.0 },
        passes: [{ order: PASS_ORDER.reflections, name: 'reflections' }],
      } as unknown as WaterFrameContext;

      pass.preparePrepass(ctx);
      expect(pass.hasPrepassWork).toBe(true);
      pass.prepass(ctx, prepassEncoder);

      const fineCount = buildTerrainGridMesh(64).indexCount;
      const coarseCount = buildTerrainCoarseIndices(64, 4).length;
      const noDiscDraws = prepassCalls.filter((c) => c.constants?.W_PREPASS_DISCARD === 0);
      const discDraws = prepassCalls.filter((c) => c.constants?.W_PREPASS_DISCARD === 1);
      // Both calm-sea tiles use Early-Z (W_PREPASS_DISCARD: 0); the >= 260 m flat tile promotes to coarse (stride-4).
      expect(noDiscDraws).toHaveLength(2);
      expect(noDiscDraws.map((d) => d.indexCount)).toEqual([fineCount, coarseCount]);
      expect(noDiscDraws[0]?.constants).toMatchObject({
        W_HAS_ONEILL_PREPASS: 0,
        W_HAS_FAR_PREPASS: 0,
        W_PREPASS_DISCARD: 0,
      });
      // Mixed river-bend stays in discard group on the fine mesh.
      expect(discDraws).toHaveLength(1);
      expect(discDraws[0]?.indexCount).toBe(fineCount);

      // When a prepass tile's far corner exceeds farFadeStartM, W_HAS_FAR_PREPASS and discard stay enabled.
      const shortFadePass = createWaterPass({
        initialQuality: 'high',
        cacheCapacity: 16,
        farFadeStartM: 300,
        farFadeEndM: 420,
      });
      await shortFadePass.init(device, ring);
      shortFadePass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 6, tu: 0 }, 'stormy-sea'),
      );
      prepassCalls.length = 0;
      const shortCtx = { ...ctx, frameSeq: 2 } as unknown as WaterFrameContext;
      shortFadePass.preparePrepass(shortCtx);
      shortFadePass.prepass(shortCtx, prepassEncoder);
      expect(prepassCalls).toHaveLength(1);
      expect(prepassCalls[0]?.constants).toMatchObject({
        W_HAS_ONEILL_PREPASS: 0,
        W_HAS_FAR_PREPASS: 1,
        W_PREPASS_DISCARD: 1,
      });

      shortFadePass.destroy();
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('encodes water prepass normals directly in wf16 and discards beyond farEnd^2 before sqrt (#736)', () => {
    expect(waterWgsl).toContain('fn octEncodeWater16(n: wvec3) -> wvec2');
    expect(waterWgsl).toContain('wf16(1e-4)');
    expect(waterWgsl).toContain('if (farDistSq >= farEnd * farEnd)');
  });

  it('pre-warms depthless fsPrepassHalf lazily when PrepassPass supports half-res and binds sceneDepthTex at group 1 (#4722)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 0x04, COPY_DST: 0x02 });

    try {
      const ring = debugRing();
      const asyncDescs: GPURenderPipelineDescriptor[] = [];
      const pipeToDesc = new Map<GPURenderPipeline, GPURenderPipelineDescriptor>();
      let resolveHalfBase!: (pipe: GPURenderPipeline) => void;
      let halfBasePromise: Promise<GPURenderPipeline> | null = null;
      const syncPrePipe = { tag: 'pre-base' } as unknown as GPURenderPipeline;
      const halfBasePipe = { tag: 'pre-half-base' } as unknown as GPURenderPipeline;
      const halfVariantPipe = { tag: 'pre-half-variant' } as unknown as GPURenderPipeline;

      const device = {
        limits: { maxTextureArrayLayers: 64 },
        createBindGroupLayout: vi.fn((desc?: { label?: string }) => ({
          label: desc?.label ?? '',
        })) as unknown as GPUDevice['createBindGroupLayout'],
        createPipelineLayout: vi.fn((desc: GPUPipelineLayoutDescriptor) => ({
          layouts: desc.bindGroupLayouts,
        })) as unknown as GPUDevice['createPipelineLayout'],
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn((desc: GPURenderPipelineDescriptor) => {
          asyncDescs.push(desc);
          const ep = desc.fragment?.entryPoint;
          if (ep === 'fsPrepassHalf') {
            if (!halfBasePromise) {
              halfBasePromise = new Promise<GPURenderPipeline>((res) => {
                resolveHalfBase = (p) => {
                  pipeToDesc.set(p, desc);
                  res(p);
                };
              });
              return halfBasePromise;
            }
            pipeToDesc.set(halfVariantPipe, desc);
            return Promise.resolve(halfVariantPipe);
          }
          const p = { tag: `${desc.label}:${ep}` } as unknown as GPURenderPipeline;
          pipeToDesc.set(p, desc);
          if (ep === 'fsPrepass') return Promise.resolve(syncPrePipe);
          return Promise.resolve(p);
        }),
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        createTexture: vi.fn(
          () =>
            ({
              createView: () => ({}) as GPUTextureView,
              destroy: vi.fn(),
            }) as unknown as GPUTexture,
        ),
        createBindGroup: vi.fn((desc: GPUBindGroupDescriptor) => ({
          label: desc.label,
        })) as unknown as GPUDevice['createBindGroup'],
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ initialQuality: 'high', cacheCapacity: 16 });
      await pass.init(device, ring);
      // init() preserves exact 5 base pipelines and waits to compile fsPrepassHalf until needed.
      expect(asyncDescs).toHaveLength(5);
      expect(pass.prepassHalfResReady).toBe(false);

      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'stormy-sea'),
      );
      const passes = [
        { order: PASS_ORDER.prepass, name: 'prepass', supportsHalfWaterPrepass: true },
        { order: PASS_ORDER.reflections, name: 'reflections' },
      ];
      const baseCtx = {
        device,
        encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: { tag: 'scene-depth' } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        width: 2429,
        height: 1518,
        targets: { internalWidth: 2429, internalHeight: 1518, views: {} },
        quality: 'high',
        timeS: 1,
        frameSeq: 1,
        ring,
        origin: { absS: 0, u: 0, h: 12 },
        view: { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.05, fovRad: 1.0 },
        passes,
      } as unknown as WaterFrameContext;

      // Frame 1 kicks off async fsPrepassHalf compile while keeping prepassHalfResReady false.
      pass.preparePrepass(baseCtx);
      expect(pass.hasPrepassWork).toBe(true);
      expect(pass.prepassHalfResReady).toBe(false);
      const halfInitDesc = asyncDescs.find((d) => d.fragment?.entryPoint === 'fsPrepassHalf');
      expect(halfInitDesc).toBeDefined();
      expect(halfInitDesc?.depthStencil).toBeUndefined();

      // Once compiled, next preparePrepass flips prepassHalfResReady to true.
      resolveHalfBase(halfBasePipe);
      await Promise.resolve();
      pass.preparePrepass({ ...baseCtx, frameSeq: 2 } as unknown as WaterFrameContext);
      expect(pass.prepassHalfResReady).toBe(true);

      // Encoding with waterPrepassHalfRes uses fsPrepassHalf pipeline and binds group(1) depthTex.
      const boundPipelines: GPURenderPipeline[] = [];
      const boundGroups: Array<{ index: number; label?: string }> = [];
      const enc = {
        setPipeline: vi.fn((p: GPURenderPipeline) => boundPipelines.push(p)),
        setBindGroup: vi.fn((index: number, bg: { label?: string }) =>
          boundGroups.push({ index, label: bg.label }),
        ),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(),
      } as unknown as GPURenderPassEncoder;
      pass.prepass(
        { ...baseCtx, frameSeq: 2, waterPrepassHalfRes: true } as unknown as WaterFrameContext,
        enc,
      );
      expect(boundPipelines.length).toBeGreaterThan(0);
      expect(pipeToDesc.get(boundPipelines[0] as GPURenderPipeline)?.fragment?.entryPoint).toBe(
        'fsPrepassHalf',
      );
      expect(boundGroups.some((g) => g.index === 1)).toBe(true);

      // WGSL keeps fsPrepass free of sceneDepthTex static usage and tests 2x2 min in fsPrepassHalf.
      const fsFullBody = waterWgsl.slice(
        waterWgsl.indexOf('fn fsPrepass('),
        waterWgsl.indexOf('fn fsPrepassHalf('),
      );
      const fsHalfBody = waterWgsl.slice(waterWgsl.indexOf('fn fsPrepassHalf('));
      expect(fsFullBody).not.toContain('sceneDepthTex');
      expect(fsHalfBody).toContain('textureLoad(sceneDepthTex');
      expect(fsHalfBody).toContain('min(min(d00, d10), min(d01, d11))');

      pass.destroy();
      expect(pass.prepassHalfResReady).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
