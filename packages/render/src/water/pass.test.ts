import { waterLookFor } from '@arcward/content';
import { createSeasonLook, emptyViewState, type RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import {
  createWaterPass,
  WATER_HDR_CAP,
  WATER_SHADER_F16_WGSL,
  WATER_SHADER_WGSL,
  type WaterFrameContext,
  waterOneillBandPairCount,
} from './pass.ts';
import { classifyWaterTileLod, WaterTileLod } from './shaders.ts';
import { generateSyntheticWaterTile } from './synthetic.ts';

const ring = {
  radiusM: 1e6,
  widthM: 50_000,
  circumferenceM: 64 * 100_000,
  rimWallHeightM: 1000,
  gravityG: 1,
  star: { colorRGB: [1, 0.96, 0.9], angularRadiusRad: 0.005 },
} as unknown as RingSpec;

describe('WaterPass lifecycle & non-finite guards (#728)', () => {
  it('fences mid-init destroy(), cleans partial allocation failures, and blocks NaN GPU uploads', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
    try {
      const makeMockDevice = (opts?: { deferPipelines?: boolean; failOnBufferCall?: number }) => {
        const textures: Array<{ label: string; destroyed: boolean }> = [];
        const buffers: Array<{ label: string; destroyed: boolean }> = [];
        const writtenFloats: Float32Array[] = [];
        const resolveGates: Array<() => void> = [];
        let bufCalls = 0;

        const device = {
          limits: { maxTextureArrayLayers: 16 },
          createSampler: vi.fn(() => ({}) as GPUSampler),
          createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
          createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
          createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
          createRenderPipelineAsync: vi.fn(async () => {
            if (opts?.deferPipelines) {
              await new Promise<void>((resolve) => {
                resolveGates.push(resolve);
              });
            }
            return {} as GPURenderPipeline;
          }),
          createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
          createTexture: vi.fn((desc: { label?: string }) => {
            const rec = { label: desc.label ?? '', destroyed: false };
            textures.push(rec);
            return {
              createView: () => ({}) as GPUTextureView,
              destroy: () => {
                rec.destroyed = true;
              },
            } as unknown as GPUTexture;
          }),
          createBuffer: vi.fn((desc: { label?: string }) => {
            bufCalls++;
            if (opts?.failOnBufferCall && bufCalls === opts.failOnBufferCall) {
              throw new Error('water buffer oom');
            }
            const rec = { label: desc.label ?? '', destroyed: false };
            buffers.push(rec);
            return {
              destroy: () => {
                rec.destroyed = true;
              },
            } as unknown as GPUBuffer;
          }),
          queue: {
            writeBuffer: vi.fn(
              (_buf: GPUBuffer, _off: number, src: ArrayBufferView | ArrayBuffer) => {
                if (src instanceof Float32Array) {
                  writtenFloats.push(new Float32Array(src));
                }
              },
            ),
            writeTexture: vi.fn(),
          },
        } as unknown as GPUDevice;
        return { device, textures, buffers, writtenFloats, resolveGates };
      };

      // 1. Mid-init destroy() cancels before allocating cache textures or buffers (zero leaks, zero zombie pipelines).
      const deferred = makeMockDevice({ deferPipelines: true });
      const pass1 = createWaterPass({ cacheCapacity: Number.NaN, windWaveGain: Number.NaN });
      const initPromise = pass1.init(deferred.device, ring);
      expect(deferred.resolveGates).toHaveLength(5);
      pass1.destroy();
      for (const resolve of deferred.resolveGates) resolve();
      await initPromise;
      expect(deferred.textures).toHaveLength(0);
      expect(deferred.buffers).toHaveLength(0);
      expect(pass1.stats.capacity).toBe(0);

      // 2. Partial post-await allocation failure cleans up cache textures and already-created buffers.
      const failing = makeMockDevice({ failOnBufferCall: 4 });
      const pass2 = createWaterPass({ cacheCapacity: 4.9 });
      await expect(pass2.init(failing.device, ring)).rejects.toThrow('water buffer oom');
      expect(failing.textures.length).toBeGreaterThan(0);
      expect(failing.textures.every((t) => t.destroyed)).toBe(true);
      expect(failing.buffers.length).toBe(3);
      expect(failing.buffers.every((b) => b.destroyed)).toBe(true);

      // 3. Finite uniform uploads even when setters/ctx carry NaN, and full cleanup on destroy().
      const ok = makeMockDevice();
      const pass3 = createWaterPass({
        cacheCapacity: 4,
        farFadeStartM: Number.NaN,
        farFadeEndM: Number.NaN,
        flowCycleS: Number.NaN,
        flowStrengthM: Number.NaN,
      });
      await pass3.init(ok.device, ring);
      pass3.setWindWaveGain(Number.NaN);
      pass3.setFarFade(Number.NaN, Number.NaN);
      pass3.setUnderwaterDepth(Number.NaN);
      pass3.setAnimationTime(Number.NaN);

      const tile = generateSyntheticWaterTile(
        ring,
        'r:w',
        { level: 0, ts: 0, tu: 0 },
        'river-bend',
      );
      expect(pass3.upsertTile(tile)).toBe(true);

      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;

      const ctx = {
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 128,
        height: 64,
        quality: 'high',
        timeS: Number.NaN,
        ring,
        origin: { absS: 0, u: 0 },
        view: { ts0: 0, s: 0, u: 0, h: 10 },
      } as unknown as WaterFrameContext;
      pass3.encode(ctx);
      expect(pass3.stats.drawnTiles).toBe(1);
      expect(Number.isFinite(pass3.stats.underwaterDepthM)).toBe(true);
      for (const arr of ok.writtenFloats) {
        for (let i = 0; i < arr.length; i++) {
          expect(Number.isFinite(arr[i])).toBe(true);
        }
      }

      // Non-finite origin skips cleanly without uploading NaN.
      pass3.encode({ ...ctx, origin: { absS: Number.NaN, u: 0 } } as unknown as WaterFrameContext);
      expect(pass3.stats.drawnTiles).toBe(0);

      pass3.destroy();
      expect(ok.textures.every((t) => t.destroyed)).toBe(true);
      expect(ok.buffers.every((b) => b.destroyed)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('culls behind-camera and out-of-range tiles and batches fine vs coarse grid draws (#747)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
    try {
      const buffers: Array<{ label: string; destroyed: boolean }> = [];
      const device = {
        limits: { maxTextureArrayLayers: 16 },
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn((desc: { label?: string }) => {
          const rec = { label: desc.label ?? '', destroyed: false };
          buffers.push(rec);
          return {
            destroy: () => {
              rec.destroyed = true;
            },
          } as unknown as GPUBuffer;
        }),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ cacheCapacity: 8, farFadeStartM: 400, farFadeEndM: 800 });
      await pass.init(device, ring);

      // 1 near fine tile ahead (0, 1, 0 -> s=64..128), 1 coarse distant tile ahead (2, 1, 0 -> s=256..512),
      // 1 behind camera (0, -8, 0 -> s=-512..-448), 1 beyond farFadeEndM (0, 20, 0 -> s=1280..1344).
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 1, tu: 0 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 2, ts: 1, tu: 0 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 99_992, tu: 0 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 20, tu: 0 }, 'stormy-sea'),
      );

      const drawCalls: Array<{ indexCount: number; instanceCount: number; firstInstance: number }> =
        [];
      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(
            (indexCount: number, instanceCount: number, _fi: number, _bv: number, fInst = 0) => {
              drawCalls.push({ indexCount, instanceCount, firstInstance: fInst });
            },
          ),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;

      const ctx = {
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'high',
        timeS: 1,
        ring,
        origin: { absS: 0, u: 0, h: 10 },
        view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: -0.1, fovRad: 1.0 },
      } as unknown as WaterFrameContext;
      pass.encode(ctx);

      expect(pass.stats.residentTiles).toBe(4);
      expect(pass.stats.drawnTiles).toBe(2);
      expect(drawCalls).toHaveLength(2);
      expect(drawCalls[0]).toMatchObject({ instanceCount: 1, firstInstance: 0 });
      expect(drawCalls[1]).toMatchObject({ instanceCount: 1, firstInstance: 1 });
      expect(drawCalls[1]?.indexCount).toBeLessThan(drawCalls[0]?.indexCount ?? 0);

      pass.destroy();
      expect(buffers.every((b) => b.destroyed)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps visible screen-edge water tiles inside padded frustum wedge and clamps fovRad < PI (#775)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
    try {
      const device = {
        limits: { maxTextureArrayLayers: 16 },
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ cacheCapacity: 8, farFadeStartM: 800, farFadeEndM: 1200 });
      await pass.init(device, ring);

      // At 16:9, fovRad = 1.0, pitch = 0, yaw = 0: screen edge is |du|/ds = aspect / f ~= 0.971.
      // Tile (level 0, ts=6, tu=6) spans s=[384,448], u=[384,448]: inner corner (448,384) has
      // u/s = 0.857 < 0.971 (visibly inside the right screen edge; previously culled by +0.15 on df).
      // Tile (level 0, ts=6, tu=11) spans s=[384,448], u=[704,768]: inner corner u/s = 1.57 > 1.12 (outside).
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 6, tu: 6 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 6, tu: 11 }, 'stormy-sea'),
      );

      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;

      const makeCtx = (fovRad: number) =>
        ({
          encoder,
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1280,
          height: 720,
          quality: 'high',
          timeS: 1,
          ring,
          origin: { absS: 0, u: 0, h: 10 },
          view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad },
        }) as unknown as WaterFrameContext;

      pass.encode(makeCtx(1.0));
      expect(pass.stats.drawnTiles).toBe(1);

      // Oversized fovRad >= Math.PI must clamp safely without inverting the wedge or culling visible tiles.
      pass.encode(makeCtx(Math.PI + 0.5));
      expect(pass.stats.drawnTiles).toBe(2);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('grows default cache capacity on high quality, aligns 4800..5520 m far-fade, and keeps mixed shoreline tiles fine (#792)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
    try {
      const textures: Array<{ label: string; layers: number; destroyed: boolean }> = [];
      const writtenParams: Float32Array[] = [];
      const device = {
        limits: { maxTextureArrayLayers: 256 },
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn((desc: { label?: string; size?: { depthOrArrayLayers?: number } }) => {
          const rec = {
            label: desc.label ?? '',
            layers: desc.size?.depthOrArrayLayers ?? 1,
            destroyed: false,
          };
          textures.push(rec);
          return {
            createView: () => ({}) as GPUTextureView,
            destroy: () => {
              rec.destroyed = true;
            },
          } as unknown as GPUTexture;
        }),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: {
          writeBuffer: vi.fn(
            (_buf: GPUBuffer, _off: number, src: ArrayBufferView | ArrayBuffer) => {
              if (src instanceof Float32Array && src.length === 32) {
                writtenParams.push(new Float32Array(src));
              }
            },
          ),
          writeTexture: vi.fn(),
        },
      } as unknown as GPUDevice;

      const pass = createWaterPass();
      await pass.init(device, ring);
      // Low and high share 256 wet-tile slots: a 96-slot low cache left tile-shaped holes in
      // wide seas on phones. Growth with deferred destruction is covered in tiles.test.ts (#1374).
      expect(pass.stats.capacity).toBe(256);

      // Upload a mixed shoreline level-2 tile (river-bend, wetCount < 4225) and a fully-wet level-2 tile (stormy-sea).
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 2, ts: 1, tu: 0 }, 'river-bend'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 2, ts: 2, tu: 0 }, 'stormy-sea'),
      );

      const drawCalls: Array<{ indexCount: number; instanceCount: number; firstInstance: number }> =
        [];
      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(
            (indexCount: number, instanceCount: number, _fi: number, _bv: number, fInst = 0) => {
              drawCalls.push({ indexCount, instanceCount, firstInstance: fInst });
            },
          ),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;

      const ctx = {
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'high',
        timeS: 1,
        ring,
        origin: { absS: 0, u: 0, h: 10 },
        view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: -0.1, fovRad: 1.0 },
      } as unknown as WaterFrameContext;
      pass.encode(ctx);

      // Switching to high keeps the same 256-slot arrays: no reallocation, nothing retired.
      expect(pass.stats.capacity).toBe(256);
      const waterArrays = textures.filter((t) => t.label.startsWith('water.') && t.layers === 256);
      expect(waterArrays.length).toBeGreaterThan(0);
      pass.encode(ctx);
      pass.encode(ctx);
      expect(waterArrays.every((t) => !t.destroyed)).toBe(true);
      // Default far-fade matches TerrainPass WATER_SUPPRESS_FLAT_BEFORE_M = 4800..5520 m.
      const lastParams = writtenParams.at(-1);
      expect(lastParams?.[16]).toBe(4800);
      expect(lastParams?.[17]).toBe(5520);
      // Level-2 mixed shoreline stays fine (batch 0); level-2 fully-wet ocean uses coarse (batch 1).
      expect(drawCalls).toHaveLength(6);
      expect(drawCalls[0]).toMatchObject({ instanceCount: 1, firstInstance: 0 });
      expect(drawCalls[1]).toMatchObject({ instanceCount: 1, firstInstance: 1 });
      expect(drawCalls[1]?.indexCount).toBeLessThan(drawCalls[0]?.indexCount ?? 0);

      pass.destroy();
      expect(textures.every((t) => t.destroyed)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('culls out-of-frustum vertical tiles, wet sub-boxes, covered parents, and batches distant shoreline tiles coarse (#736)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
    try {
      const device = {
        limits: { maxTextureArrayLayers: 16 },
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ cacheCapacity: 16, farFadeStartM: 1200, farFadeEndM: 2000 });
      await pass.init(device, ring);

      // 1. Covered parent deduplication: parent (1, 0, 0) + its 4 children (0, 0..1, 0..1) -> only 4 children draw.
      const parent = generateSyntheticWaterTile(
        ring,
        'r:w',
        { level: 1, ts: 0, tu: 0 },
        'stormy-sea',
      );
      pass.upsertTile(parent);
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          pass.upsertTile(
            generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: dx, tu: dy }, 'stormy-sea'),
          );
        }
      }
      // 2. Distant mixed shoreline at level 3 (ts=2, tu=0 -> s=1024..1536, edge=512m): switches to coarse batch.
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 3, ts: 2, tu: 0 }, 'stormy-sea'),
      );

      const drawCalls: Array<{ indexCount: number; instanceCount: number }> = [];
      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn((indexCount: number, instanceCount: number) => {
            drawCalls.push({ indexCount, instanceCount });
          }),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;

      const baseCtx = {
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1920,
        height: 1080,
        quality: 'high',
        timeS: 1,
        ring,
        origin: { absS: 0, u: 0, h: 10 },
      };

      // Looking straight ahead from s=-10 m at h=10 m:
      // 4 children + L3 tile draw (5 total, parent (1,0,0) skipped; near L0 children are fine, far L0/L3 are coarse).
      pass.encode({
        ...baseCtx,
        view: { ts0: 0, s: -10, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1.0 },
      } as unknown as WaterFrameContext);
      expect(pass.stats.drawnTiles).toBe(5);
      expect(drawCalls).toHaveLength(2);
      const indexCounts = drawCalls.map((c) => c.indexCount).sort((a, b) => a - b);
      expect(indexCounts[0]).toBeLessThan(indexCounts[1] ?? 0);
      const beginMock = encoder.beginRenderPass as ReturnType<typeof vi.fn>;
      const firstDesc = beginMock.mock.calls[0]?.[0] as GPURenderPassDescriptor | undefined;
      expect(firstDesc?.depthStencilAttachment?.depthReadOnly).toBe(true);
      expect(firstDesc?.depthStencilAttachment?.view).toBeUndefined(); // cleared in finally

      // Re-encoding with the same depthView reuses the cached water.depth bind group (0 extra creates).
      const bgMock = device.createBindGroup as ReturnType<typeof vi.fn>;
      const depthCreatesAfterFirst = bgMock.mock.calls.filter(
        (c) => (c[0] as { label?: string })?.label === 'water.depth',
      ).length;
      expect(depthCreatesAfterFirst).toBe(1);
      pass.encode({
        ...baseCtx,
        view: { ts0: 0, s: -10, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1.0 },
      } as unknown as WaterFrameContext);
      expect(
        bgMock.mock.calls.filter((c) => (c[0] as { label?: string })?.label === 'water.depth')
          .length,
      ).toBe(1);

      // Depthless sharedColorPass draws directly without opening a new render pass.
      const sharedCalls: number[] = [];
      const sharedEnc = {
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn((_ic: number, inst: number) => sharedCalls.push(inst)),
      } as unknown as GPURenderPassEncoder;
      const passesBeforeShared = beginMock.mock.calls.length;
      pass.encode({
        ...baseCtx,
        sharedColorPass: { encoder: sharedEnc, hasDepth: false },
        view: { ts0: 0, s: -10, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1.0 },
      } as unknown as WaterFrameContext);
      expect(beginMock.mock.calls.length).toBe(passesBeforeShared);
      expect(sharedCalls.reduce((a, b) => a + b, 0)).toBe(5);

      // Read-only depth sharedColorPass coalesces with hardware Early-Z pipeline (`W_HW_DEPTH = 1`).
      sharedCalls.length = 0;
      pass.encode({
        ...baseCtx,
        sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
        targets: { internalWidth: 960, internalHeight: 540 },
        view: { ts0: 0, s: -10, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1.0 },
      } as unknown as WaterFrameContext);
      expect(beginMock.mock.calls.length).toBe(passesBeforeShared);
      expect(sharedCalls.reduce((a, b) => a + b, 0)).toBe(5);
      expect(sharedEnc.setViewport).toHaveBeenLastCalledWith(0, 0, 960, 540, 0, 1);
      expect(sharedEnc.setScissorRect).toHaveBeenLastCalledWith(0, 0, 960, 540);

      // Missing frameUniforms skips cleanly without opening a render pass.
      pass.encode({
        ...baseCtx,
        frameUniforms: undefined as unknown as GPUBuffer,
        view: { ts0: 0, s: -10, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1.0 },
      } as unknown as WaterFrameContext);
      expect(beginMock.mock.calls.length).toBe(passesBeforeShared);

      // Zero `discard` in water lit fragment shader (`fn fs`) so Metal 3 TBDR Early-Z stays enabled.
      const fsIdx = WATER_SHADER_WGSL.indexOf('fn fs(');
      expect(fsIdx).toBeGreaterThan(0);
      expect(WATER_SHADER_WGSL.slice(fsIdx)).not.toContain('discard;');
      expect(WATER_SHADER_WGSL).toContain('override W_HW_DEPTH: bool = false;');
      expect(WATER_SHADER_WGSL).toContain('override W_HAS_ONEILL_LIT: bool = true;');
      expect(WATER_SHADER_WGSL).toContain('override W_HAS_FAR_LIT: bool = true;');

      // Looking sharply up (pitch = +0.9 rad, camera at h = 250 m above water h = 0 m) culls near-below tiles outside vertical frustum.
      drawCalls.length = 0;
      pass.clearTiles();
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 4, tu: 0 }, 'stormy-sea'),
      );
      pass.encode({
        ...baseCtx,
        origin: { absS: 0, u: 0, h: 250 },
        view: { ts0: 0, s: 0, u: 0, h: 250, yaw: 0, pitch: 0.9, fovRad: 0.8 },
      } as unknown as WaterFrameContext);
      expect(pass.stats.drawnTiles).toBe(0);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preparePrepass sets hasPrepassWork for dry vs wet frames, reuses prepared batches, and resets on clearTiles/destroy', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 0x04,
      COPY_DST: 0x02,
      RENDER_ATTACHMENT: 0x10,
    });
    try {
      const writeBuffer = vi.fn();
      const device = {
        limits: { maxTextureArrayLayers: 256 },
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: {
          writeBuffer,
          writeTexture: vi.fn(),
        },
      } as unknown as GPUDevice;

      const pass = createWaterPass();
      await pass.init(device, ring);

      const prepassDrawCalls: number[] = [];
      const litDrawCalls: number[] = [];
      const prepassEncoder = {
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn((_ic: number, instanceCount: number) => {
          prepassDrawCalls.push(instanceCount);
        }),
      } as unknown as GPURenderPassEncoder;
      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn((_ic: number, instanceCount: number) => {
            litDrawCalls.push(instanceCount);
          }),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;

      const mkCtx = (frameSeq: number) =>
        ({
          encoder,
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1280,
          height: 720,
          quality: 'high',
          timeS: 1,
          frameSeq,
          ring,
          origin: { absS: 0, u: 0, h: 50 },
          view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: -0.1, fovRad: 1.0 },
        }) as unknown as WaterFrameContext;

      // 1. Dry frame (no wet tiles): hasPrepassWork stays false and neither prepass nor encode draws.
      pass.preparePrepass(mkCtx(1));
      expect(pass.hasPrepassWork).toBe(false);
      pass.encode(mkCtx(1));
      expect(litDrawCalls).toHaveLength(0);

      // 2. Wet frame: preparePrepass uploads once; prepass() and encode() reuse the prepared batch.
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'river-bend'),
      );
      writeBuffer.mockClear();
      pass.preparePrepass(mkCtx(2));
      expect(pass.hasPrepassWork).toBe(true);
      const writesAfterPrepare = writeBuffer.mock.calls.length;
      expect(writesAfterPrepare).toBeGreaterThan(0);

      pass.prepass(mkCtx(2), prepassEncoder);
      expect(prepassDrawCalls).toEqual([1]);
      expect(writeBuffer.mock.calls.length).toBe(writesAfterPrepare);

      pass.encode(mkCtx(2));
      expect(litDrawCalls).toEqual([1]);
      expect(writeBuffer.mock.calls.length).toBe(writesAfterPrepare);

      // 3. clearTiles resets hasPrepassWork to false.
      pass.clearTiles();
      expect(pass.hasPrepassWork).toBe(false);

      // 4. destroy resets hasPrepassWork to false.
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'river-bend'),
      );
      pass.preparePrepass(mkCtx(3));
      expect(pass.hasPrepassWork).toBe(true);
      pass.destroy();
      expect(pass.hasPrepassWork).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('deduplicates coarse water parents covered by four finer wet/dry children and restores parent when a child is removed', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 0x04,
      COPY_DST: 0x02,
      RENDER_ATTACHMENT: 0x10,
    });
    try {
      const device = {
        limits: { maxTextureArrayLayers: 256 },
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass();
      await pass.init(device, ring);

      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;

      const ctx = {
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'high',
        timeS: 1,
        ring,
        origin: { absS: 0, u: 256, h: 120 },
        view: { ts0: 0, s: 0, u: 256, h: 120, yaw: 0, pitch: -0.1, fovRad: 1.0 },
      } as unknown as WaterFrameContext;

      // Upload coarse L1 parent (1/1/0, spanning s=[512..1024], u=[0..512]) plus 3 wet L0 children.
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 1, ts: 1, tu: 0 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 2, tu: 0 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 3, tu: 0 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 2, tu: 1 }, 'stormy-sea'),
      );
      pass.encode(ctx);
      // 4th child missing -> parent stays drawn so no hole opens (1 parent + 3 children = 4).
      expect(pass.stats.drawnTiles).toBe(4);

      // 4th child (0/3/1) arrives as confirmed dry tile -> all 4 quadrants covered -> parent skipped!
      const dryChild = generateSyntheticWaterTile(
        ring,
        'r:w',
        { level: 0, ts: 3, tu: 1 },
        'stormy-sea',
      );
      dryChild.waterKind?.fill(0);
      expect(pass.upsertTile(dryChild)).toBe(false);
      pass.encode(ctx);
      expect(pass.stats.drawnTiles).toBe(3);

      // Removing a wet child immediately uncovers the parent again (1 parent + 2 children = 3).
      expect(pass.removeTile({ level: 0, ts: 2, tu: 0 })).toBe(true);
      pass.encode(ctx);
      expect(pass.stats.drawnTiles).toBe(3);

      // Restoring all 4 children as wet suppresses the parent (0 parents + 4 wet children = 4).
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 2, tu: 0 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 3, tu: 1 }, 'stormy-sea'),
      );
      pass.encode(ctx);
      expect(pass.stats.drawnTiles).toBe(4);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves steep-cliff 1-ring shoreline aprons, evaluates macro ocean swells, and keeps L3 mixed shorelines fine (#1049)', async () => {
    // 1. WGSL contract: dry-vertex collapse checks kindId == 0u (not depthM < -12) so steep
    // coastal cliffs keep their 1-ring bank apron, while distant water evaluates macro swells.
    expect(WATER_SHADER_WGSL).toContain('if (cov <= 0.0 && kindId == 0u)');
    expect(WATER_SHADER_WGSL).not.toContain('if (cov <= 0.0 && depthM < -12.0)');
    expect(WATER_SHADER_WGSL).toContain('fn evaluateMacroSwell(');
    expect(WATER_SHADER_WGSL).toContain('let specRough = clamp(');
    expect(WATER_SHADER_WGSL).toContain('let shoreMaxDepth = select(');

    // 2. Mixed L3 shoreline tile stays on the exact 64x64 fine mesh while fully-wet L3 ocean
    // switches to the stride-4 16x16 coarse batch.
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
    try {
      const device = {
        limits: { maxTextureArrayLayers: 64 },
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ cacheCapacity: 16, farFadeStartM: 4800, farFadeEndM: 5520 });
      await pass.init(device, ring);

      // L3 mixed sea shoreline (flatSurface = true, half wet, s=1024..1536, ~1 km ahead)
      // plus L3 fully-wet ocean (ts=3, tu=0).
      const mixedCoast = generateSyntheticWaterTile(
        ring,
        'r:w',
        { level: 3, ts: 2, tu: 0 },
        'stormy-sea',
      );
      if (mixedCoast.waterKind) {
        for (let i = 0; i < Math.floor(mixedCoast.waterKind.length / 2); i++) {
          mixedCoast.waterKind[i] = 0;
        }
      }
      pass.upsertTile(mixedCoast);
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 3, ts: 3, tu: 0 }, 'stormy-sea'),
      );

      const drawCalls: Array<{ indexCount: number; instanceCount: number; firstInstance: number }> =
        [];
      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(
            (
              indexCount: number,
              instanceCount: number,
              _fi: number,
              _bv: number,
              first: number,
            ) => {
              drawCalls.push({ indexCount, instanceCount, firstInstance: first });
            },
          ),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;

      pass.encode({
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'high',
        timeS: 1,
        ring,
        origin: { absS: 0, u: 256, h: 120 },
        view: { ts0: 0, s: 0, u: 256, h: 120, yaw: 0, pitch: -0.1, fovRad: 1.0 },
      } as unknown as WaterFrameContext);

      expect(pass.stats.drawnTiles).toBe(2);
      expect(drawCalls).toHaveLength(2);
      // Batch 0 = fine 64x64 (L3 sea-coast mixed shoreline); Batch 1 = coarse 16x16 (L3 stormy-sea).
      expect(drawCalls[0]).toMatchObject({ instanceCount: 1, firstInstance: 0 });
      expect(drawCalls[1]).toMatchObject({ instanceCount: 1, firstInstance: 1 });
      expect(drawCalls[1]?.indexCount).toBeLessThan(drawCalls[0]?.indexCount ?? 0);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('WaterPass shader refraction, SSR seam & NaN guards (#1194)', () => {
  it('enforces sceneDepth dry-edge rejection, smooth 55..110 m prepass crossfade, NaN-safe half-vector, and shallow caustics/SSS', () => {
    // 1. Dry-edge / foreground-occluder rejection on screen-space refraction.
    expect(WATER_SHADER_WGSL).toContain('textureDimensions(sceneDepthTex, 0)');
    expect(WATER_SHADER_WGSL).toContain(
      'select(candUv, screenUv, refractZ >= in.pos.z || refractZ <= 0.0)',
    );

    // 2. Smooth 55..110 m prepass normal crossfade (no hard 90 m SSR ring seam).
    expect(WATER_SHADER_WGSL).not.toContain('if (distSq >= 8100.0)');
    expect(WATER_SHADER_WGSL).toContain('smoothstep(55.0, 110.0, distM)');

    // 3. No unguarded normalize(L + V) or normalize(frame.sunDir.xyz) NaN hazards in HDR output.
    expect(WATER_SHADER_WGSL).not.toContain('normalize(L + V)');
    expect(WATER_SHADER_WGSL).not.toContain('normalize(frame.sunDir.xyz)');
    expect(WATER_SHADER_WGSL).toContain('if (hLen2 > 1e-8)');

    // 4. Zero-extra-fetch shallow seabed caustics and energy-conserving backlit wave-crest SSS.
    expect(WATER_SHADER_WGSL).toContain('let cRidge =');
    expect(WATER_SHADER_WGSL).toContain('mix(underCol + sss, reflCol, fresnel) + spec');
  });
});

describe('WaterPass coalesced underwater overlay, dynres viewport, clamped depth, and pass guards (#1374)', () => {
  it('coalesces underwater fog into sharedColorPass with internal target viewport/scissor and guards standalone passes', async () => {
    expect(WATER_SHADER_WGSL).toContain('let depthPx = clamp(');
    expect(WATER_SHADER_WGSL).toContain('let sceneZ = textureLoad(sceneDepthTex, depthPx, 0);');

    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
    try {
      const device = {
        limits: { maxTextureArrayLayers: 16 },
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ cacheCapacity: 4 });
      await pass.init(device, ring);
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'stormy-sea'),
      );
      pass.setUnderwaterDepth(2.5);

      const viewports: Array<readonly number[]> = [];
      const scissors: Array<readonly number[]> = [];
      const sharedEnc = {
        setViewport: vi.fn(
          (x: number, y: number, w: number, h: number, minD: number, maxD: number) =>
            viewports.push([x, y, w, h, minD, maxD]),
        ),
        setScissorRect: vi.fn((x: number, y: number, w: number, h: number) =>
          scissors.push([x, y, w, h]),
        ),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(),
        draw: vi.fn(),
      } as unknown as GPURenderPassEncoder;

      const beginRenderPass = vi.fn();
      const encoder = { beginRenderPass } as unknown as GPUCommandEncoder;
      const baseCtx = {
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1920,
        height: 1080,
        targets: {
          internalWidth: 960,
          internalHeight: 540,
          outputWidth: 1920,
          outputHeight: 1080,
          views: {},
        },
        sharedColorPass: { encoder: sharedEnc, hasDepth: false },
        quality: 'high',
        timeS: 1,
        ring,
        origin: { absS: 0, u: 0, h: -2.5 },
        view: { ts0: 0, s: 0, u: 0, h: -2.5, yaw: 0, pitch: 0, fovRad: 1.0 },
      } as unknown as WaterFrameContext;

      pass.encode(baseCtx);
      // Both water surface and underwater overlay coalesce into sharedColorPass (0 new render passes).
      expect(beginRenderPass).not.toHaveBeenCalled();
      expect(sharedEnc.drawIndexed).toHaveBeenCalled();
      expect(sharedEnc.draw).toHaveBeenCalledWith(3);
      expect(viewports.length).toBeGreaterThanOrEqual(2);
      for (const vp of viewports) expect(vp).toEqual([0, 0, 960, 540, 0, 1]);
      for (const sc of scissors) expect(sc).toEqual([0, 0, 960, 540]);

      // Standalone water & underwater passes end cleanly and clear attachment views on draw throw.
      const capturedDescs: GPURenderPassDescriptor[] = [];
      let waterEnds = 0;
      const throwingWaterEnc = {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          capturedDescs.push(desc);
          return {
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            setVertexBuffer: vi.fn(),
            setIndexBuffer: vi.fn(),
            drawIndexed: vi.fn(() => {
              throw new Error('water draw boom');
            }),
            draw: vi.fn(),
            end: vi.fn(() => {
              waterEnds++;
            }),
          };
        }),
      } as unknown as GPUCommandEncoder;
      expect(() =>
        pass.encode({
          ...baseCtx,
          encoder: throwingWaterEnc,
          sharedColorPass: undefined,
        } as unknown as WaterFrameContext),
      ).toThrow('water draw boom');
      expect(waterEnds).toBe(1);
      const waterAtt = capturedDescs[0]?.colorAttachments
        ? Array.from(capturedDescs[0].colorAttachments)[0]
        : undefined;
      expect(waterAtt?.view).toBeUndefined();

      let uwEnds = 0;
      const throwingUwEnc = {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          capturedDescs.push(desc);
          return {
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            setVertexBuffer: vi.fn(),
            setIndexBuffer: vi.fn(),
            drawIndexed: vi.fn(),
            draw: vi.fn(() => {
              throw new Error('underwater draw boom');
            }),
            end: vi.fn(() => {
              uwEnds++;
            }),
          };
        }),
      } as unknown as GPUCommandEncoder;
      expect(() =>
        pass.encode({
          ...baseCtx,
          encoder: throwingUwEnc,
          sharedColorPass: undefined,
        } as unknown as WaterFrameContext),
      ).toThrow('underwater draw boom');
      // 1 water pass + 1 underwater pass both ended; both attachment view refs cleared.
      expect(uwEnds).toBe(2);
      const uwAtt = capturedDescs.at(-1)?.colorAttachments
        ? Array.from(capturedDescs.at(-1)?.colorAttachments ?? [])[0]
        : undefined;
      expect(uwAtt?.view).toBeUndefined();

      // Partial targets with invalid internalWidth/internalHeight fall back to ctx.width/ctx.height (#1554).
      viewports.length = 0;
      scissors.length = 0;
      pass.encode({
        ...baseCtx,
        targets: {
          internalWidth: 0,
          internalHeight: Number.NaN,
          outputWidth: 1920,
          outputHeight: 1080,
          views: {},
        },
      } as unknown as WaterFrameContext);
      expect(viewports.length).toBeGreaterThanOrEqual(2);
      for (const vp of viewports) expect(vp).toEqual([0, 0, 1920, 1080, 0, 1]);
      for (const sc of scissors) expect(sc).toEqual([0, 0, 1920, 1080]);

      // beginRenderPass throw clears both #colorAttachment.view and #uwColorAttachment.view (#1554).
      const beginThrowDescs: GPURenderPassDescriptor[] = [];
      const throwingBeginWaterEnc = {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          beginThrowDescs.push(desc);
          throw new Error('water beginRenderPass boom');
        }),
      } as unknown as GPUCommandEncoder;
      expect(() =>
        pass.encode({
          ...baseCtx,
          encoder: throwingBeginWaterEnc,
          sharedColorPass: undefined,
        } as unknown as WaterFrameContext),
      ).toThrow('water beginRenderPass boom');
      const waterBeginAtt = beginThrowDescs[0]?.colorAttachments
        ? Array.from(beginThrowDescs[0].colorAttachments)[0]
        : undefined;
      expect(waterBeginAtt?.view).toBeUndefined();

      let beginCallCount = 0;
      const throwingBeginUwEnc = {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          beginThrowDescs.push(desc);
          beginCallCount++;
          if (beginCallCount === 2) throw new Error('underwater beginRenderPass boom');
          return {
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            setVertexBuffer: vi.fn(),
            setIndexBuffer: vi.fn(),
            drawIndexed: vi.fn(),
            draw: vi.fn(),
            end: vi.fn(),
          };
        }),
      } as unknown as GPUCommandEncoder;
      expect(() =>
        pass.encode({
          ...baseCtx,
          encoder: throwingBeginUwEnc,
          sharedColorPass: undefined,
        } as unknown as WaterFrameContext),
      ).toThrow('underwater beginRenderPass boom');
      const uwBeginAtt = beginThrowDescs.at(-1)?.colorAttachments
        ? Array.from(beginThrowDescs.at(-1)?.colorAttachments ?? [])[0]
        : undefined;
      expect(uwBeginAtt?.view).toBeUndefined();

      // WGSL eager-select inverseSqrt(0) & internalSize.y guards (#1554).
      expect(WATER_SHADER_WGSL).toContain('fn safeNormalizeWater');
      expect(WATER_SHADER_WGSL).toContain('inverseSqrt(max(len2, 1e-8))');
      expect(WATER_SHADER_WGSL).not.toContain('inverseSqrt(sunLen2)');
      expect(WATER_SHADER_WGSL).toContain(
        'frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5',
      );

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards WGSL clamp(low>high), smoothstep, depthDims & u32 casts, supports sync pipeline fallback, and isolates throwing end()/destroy() (#1861)', async () => {
    // 1. WGSL guards in water.wgsl.
    expect(WATER_SHADER_WGSL).toContain('let specLo = min(baseRough, 0.24);');
    expect(WATER_SHADER_WGSL).toContain('let farStart = max(water.tuning.x, 0.0);');
    expect(WATER_SHADER_WGSL).toContain('let farEnd = max(water.tuning.y, farStart + 1.0);');
    expect(WATER_SHADER_WGSL).toContain('if (depthDims.x <= 0 || depthDims.y <= 0)');
    expect(WATER_SHADER_WGSL).toContain('u32(max(round(metaSample.g * 255.0), 0.0))');
    expect(WATER_SHADER_WGSL).toContain('u32(max(round(in.worldCoordInfo.w), 0.0))');

    // 2. Sync createRenderPipeline fallback + throwing end() view cleanup + throwing destroy() isolation.
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
    try {
      let destroyAttempts = 0;
      const syncDevice = {
        limits: { maxTextureArrayLayers: 16 },
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(() => {
            destroyAttempts++;
            throw new Error('texture destroy boom');
          }),
        })),
        createBuffer: vi.fn(() => ({
          destroy: vi.fn(() => {
            destroyAttempts++;
            throw new Error('buffer destroy boom');
          }),
        })),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ cacheCapacity: 4 });
      await pass.init(syncDevice, ring);
      expect((syncDevice.createRenderPipeline as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        5,
      );

      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'stormy-sea'),
      );
      pass.setUnderwaterDepth(2.0);

      // Throwing water pass.end() clears #colorAttachment.view.
      const endDescs: GPURenderPassDescriptor[] = [];
      const makeEndThrowEncoder = (throwOnCall: number) => {
        let calls = 0;
        return {
          beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
            endDescs.push(desc);
            calls++;
            const shouldThrow = calls === throwOnCall;
            return {
              setPipeline: vi.fn(),
              setBindGroup: vi.fn(),
              setVertexBuffer: vi.fn(),
              setIndexBuffer: vi.fn(),
              drawIndexed: vi.fn(),
              draw: vi.fn(),
              end: vi.fn(() => {
                if (shouldThrow) throw new Error(`end boom ${calls}`);
              }),
            };
          }),
        } as unknown as GPUCommandEncoder;
      };

      const ctxBase = {
        frameUniforms: {} as GPUBuffer,
        colorView: { id: 'c' } as unknown as GPUTextureView,
        depthView: { id: 'd' } as unknown as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'high',
        timeS: 1,
        ring,
        origin: { absS: 0, u: 0, h: -2 },
        view: { ts0: 0, s: 0, u: 0, h: -2, yaw: 0, pitch: 0, fovRad: 1.0 },
      };

      expect(() =>
        pass.encode({
          ...ctxBase,
          encoder: makeEndThrowEncoder(1),
        } as unknown as WaterFrameContext),
      ).toThrow('end boom 1');
      expect(Array.from(endDescs.at(-1)?.colorAttachments ?? [])[0]?.view).toBeUndefined();

      expect(() =>
        pass.encode({
          ...ctxBase,
          encoder: makeEndThrowEncoder(2),
        } as unknown as WaterFrameContext),
      ).toThrow('end boom 2');
      expect(Array.from(endDescs.at(-1)?.colorAttachments ?? [])[0]?.view).toBeUndefined();

      // Throwing destroy() isolates all buffers and textures without throwing.
      expect(() => pass.destroy()).not.toThrow();
      expect(destroyAttempts).toBeGreaterThanOrEqual(10);
      expect(pass.stats.residentTiles).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('specializes water.lit and water.prepass pipelines cleanly and caches variants across frames', async () => {
    expect(WATER_SHADER_WGSL).toContain('override W_IS_HERO: bool = true;');
    expect(WATER_SHADER_WGSL).toContain('override W_HAS_EMISSIVE: bool = true;');
    expect(WATER_SHADER_WGSL).toContain('override W_HAS_SCENE_COPY: bool = true;');
    expect(WATER_SHADER_WGSL).toContain('override W_HAS_REFL: bool = true;');
    expect(WATER_SHADER_WGSL).toContain('override W_CAN_FLY: bool = true;');
    expect(WATER_SHADER_WGSL).toContain('override W_HAS_MICRO: bool = true;');

    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
    try {
      const syncDescs: GPURenderPipelineDescriptor[] = [];
      const syncPipelines: Array<{ tag: string }> = [];
      const syncDevice = {
        limits: { maxTextureArrayLayers: 16 },
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => {
          syncDescs.push(desc);
          const pipe = { tag: `${desc.label}:${syncDescs.length}` };
          syncPipelines.push(pipe);
          return pipe as unknown as GPURenderPipeline;
        }),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ initialQuality: 'low', cacheCapacity: 4 });
      await pass.init(syncDevice, ring);
      expect(syncDescs.length).toBe(5);
      expect(syncDescs[0]?.vertex.constants).toEqual({ W_IS_HERO: 0, W_HAS_ICE: 1 });
      expect(syncDescs[0]?.fragment?.constants).toEqual({
        W_IS_HERO: 0,
        W_HAS_EMISSIVE: 0,
        W_HAS_SCENE_COPY: 0,
        W_HAS_REFL: 0,
        W_CAN_FLY: 1,
        W_HAS_MICRO: 1,
        W_HAS_ONEILL_LIT: 1,
        W_HAS_FAR_LIT: 1,
        W_HAS_ICE: 1,
        W_HW_DEPTH: 0,
      });
      expect(syncDescs[1]?.fragment?.constants).toEqual({
        W_IS_HERO: 0,
        W_HAS_EMISSIVE: 0,
        W_HAS_SCENE_COPY: 0,
        W_HAS_REFL: 0,
        W_CAN_FLY: 1,
        W_HAS_MICRO: 1,
        W_HAS_ONEILL_LIT: 1,
        W_HAS_FAR_LIT: 1,
        W_HAS_ICE: 1,
        W_HW_DEPTH: 1,
      });
      expect(syncDescs[1]?.depthStencil).toEqual({
        format: 'depth32float',
        depthWriteEnabled: false,
        depthCompare: 'greater',
      });
      expect(syncDescs[2]?.vertex.constants).toEqual({ W_IS_HERO: 1, W_HAS_ICE: 1 });
      expect(syncDescs[2]?.fragment?.constants).toEqual({
        W_CAN_FLY: 1,
        W_HAS_MICRO: 1,
        W_HAS_ONEILL_PREPASS: 1,
        W_HAS_FAR_PREPASS: 1,
        W_PREPASS_DISCARD: 1,
        W_HAS_ICE: 1,
      });

      pass.setUnderwaterDepth(0);
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'river-bend'),
      );
      const usedPipelines: unknown[] = [];
      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: (p: unknown) => usedPipelines.push(p),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;
      const baseCtx = {
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: { id: 'c' } as unknown as GPUTextureView,
        depthView: { id: 'd' } as unknown as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'low' as const,
        timeS: 1,
        ring,
        origin: { absS: 0, u: 0, h: 12 },
        view: { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0, fovRad: 1.0 },
      } as unknown as WaterFrameContext;

      // Ground-level low-quality frame compiles the W_CAN_FLY=0, W_HW_DEPTH=1 variant once and caches on repeat.
      pass.encode(baseCtx);
      expect(syncDescs.length).toBe(6);
      expect(syncDescs[5]?.fragment?.constants).toEqual({
        W_IS_HERO: 0,
        W_HAS_EMISSIVE: 0,
        W_HAS_SCENE_COPY: 0,
        W_HAS_REFL: 0,
        W_CAN_FLY: 0,
        W_HAS_MICRO: 1,
        W_HW_DEPTH: 1,
        W_HAS_ONEILL_LIT: 0,
        W_HAS_FAR_LIT: 0,
        W_HAS_ICE: 1,
      });
      pass.encode(baseCtx);
      expect(syncDescs.length).toBe(6);
      expect(usedPipelines.at(-1)).toBe(syncPipelines[5]);

      // Switching to high + sceneCopy + reflection + emissive compiles once and caches on repeat.
      const baseLook = waterLookFor('default');
      pass.setLook({ ...baseLook, emissiveRGB: [0.04, 0.16, 0.06] });
      const heroCtx = {
        ...baseCtx,
        quality: 'high' as const,
        sceneCopyView: { id: 'sc' } as unknown as GPUTextureView,
        reflectionView: { id: 'rf' } as unknown as GPUTextureView,
      } as unknown as WaterFrameContext;
      pass.encode(heroCtx);
      expect(syncDescs.length).toBe(7);
      expect(syncDescs[6]?.fragment?.constants).toEqual({
        W_IS_HERO: 1,
        W_HAS_EMISSIVE: 1,
        W_HAS_SCENE_COPY: 1,
        W_HAS_REFL: 1,
        W_CAN_FLY: 0,
        W_HAS_MICRO: 1,
        W_HW_DEPTH: 1,
        W_HAS_ONEILL_LIT: 0,
        W_HAS_FAR_LIT: 0,
        W_HAS_ICE: 1,
      });
      pass.encode(heroCtx);
      expect(syncDescs.length).toBe(7);
      expect(usedPipelines.at(-1)).toBe(syncPipelines[6]);
      expect(usedPipelines.at(-1)).toBe(usedPipelines.at(-2));

      // High-altitude flight > 120 m specializes W_CAN_FLY=1, W_HAS_MICRO=0 for both prepass & lit.
      const flyCtx = {
        ...heroCtx,
        frameSeq: 99,
        origin: { absS: 32, u: 32, h: 600 },
        view: { ts0: 0, s: 32, u: 32, h: 600, yaw: 0, pitch: -1.4, fovRad: 1.0 },
      } as unknown as WaterFrameContext;
      pass.preparePrepass(flyCtx);
      const prePassEnc = {
        setPipeline: (p: unknown) => usedPipelines.push(p),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(),
      } as unknown as GPURenderPassEncoder;
      pass.prepass(flyCtx, prePassEnc);
      expect(syncDescs.length).toBe(8);
      expect(syncDescs[7]?.fragment?.constants).toEqual({
        W_CAN_FLY: 1,
        W_HAS_MICRO: 0,
        W_HAS_ONEILL_PREPASS: 0,
        W_HAS_FAR_PREPASS: 0,
        W_PREPASS_DISCARD: 1,
        W_HAS_ICE: 1,
      });
      pass.encode(flyCtx);
      expect(syncDescs.length).toBe(9);
      expect(syncDescs[8]?.fragment?.constants).toEqual({
        W_IS_HERO: 1,
        W_HAS_EMISSIVE: 1,
        W_HAS_SCENE_COPY: 1,
        W_HAS_REFL: 1,
        W_CAN_FLY: 1,
        W_HAS_MICRO: 0,
        W_HW_DEPTH: 1,
        W_HAS_ONEILL_LIT: 0,
        W_HAS_FAR_LIT: 0,
        W_HAS_ICE: 1,
      });

      pass.destroy();

      // Non-blocking createRenderPipelineAsync specialization returns fallback cleanly while
      // compiling, deduplicates concurrent compiles, swaps cleanly when resolved, and fences destroy().
      const asyncDescs: GPURenderPipelineDescriptor[] = [];
      const asyncGates: Array<(p: GPURenderPipeline) => void> = [];
      const asyncInitPipe = { tag: 'async-init' } as unknown as GPURenderPipeline;
      const asyncHwInitPipe = { tag: 'async-hw-init' } as unknown as GPURenderPipeline;
      const asyncPrePipe = { tag: 'async-pre-init' } as unknown as GPURenderPipeline;
      const asyncUwPipe = { tag: 'async-uw' } as unknown as GPURenderPipeline;
      const asyncUwRoPipe = { tag: 'async-uw-ro' } as unknown as GPURenderPipeline;
      const asyncDev = {
        ...syncDevice,
        createRenderPipeline: vi.fn(() => {
          throw new Error('must not block on sync createRenderPipeline when async exists');
        }),
        createRenderPipelineAsync: vi.fn((desc: GPURenderPipelineDescriptor) => {
          asyncDescs.push(desc);
          if (asyncDescs.length === 1) return Promise.resolve(asyncInitPipe);
          if (asyncDescs.length === 2) return Promise.resolve(asyncHwInitPipe);
          if (asyncDescs.length === 3) return Promise.resolve(asyncPrePipe);
          if (asyncDescs.length === 4) return Promise.resolve(asyncUwPipe);
          if (asyncDescs.length === 5) return Promise.resolve(asyncUwRoPipe);
          return new Promise<GPURenderPipeline>((resolve) => {
            asyncGates.push(resolve);
          });
        }),
      } as unknown as GPUDevice;

      const asyncPass = createWaterPass({ initialQuality: 'low', cacheCapacity: 4 });
      await asyncPass.init(asyncDev, ring);
      asyncPass.setUnderwaterDepth(0);
      asyncPass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'river-bend'),
      );
      usedPipelines.length = 0;
      asyncPass.encode(baseCtx);
      asyncPass.encode(baseCtx);
      expect(asyncDescs.length).toBe(6);
      expect(usedPipelines).toEqual([asyncHwInitPipe, asyncHwInitPipe]);
      const specialized = { tag: 'async-ground-spec' } as unknown as GPURenderPipeline;
      asyncGates[0]?.(specialized);
      await Promise.resolve();
      asyncPass.encode(baseCtx);
      expect(usedPipelines.at(-1)).toBe(specialized);

      // Late async resolution after destroy() is ignored cleanly without leaving stale state.
      asyncPass.encode(heroCtx);
      expect(asyncDescs.length).toBe(7);
      asyncPass.destroy();
      asyncGates[1]?.({ tag: 'zombie' } as unknown as GPURenderPipeline);
      await Promise.resolve();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('attenuates dusk/night shoreline foam, breaks up calm pond shore strips, and smooths calm-water SSR reflections', () => {
    // 1. Sun-elevation + sunVis ambient attenuation prevents neon-white shoreline foam in dusk shadow.
    expect(WATER_SHADER_WGSL).toContain('let sunElev = clamp(f32(L.z) * 2.5 + 0.12, 0.0, 1.0);');
    expect(WATER_SHADER_WGSL).toContain('let dayLight = sunVis * wf16(sunElev);');
    expect(WATER_SHADER_WGSL).toContain(
      'let foamIrrad = sunCol * (ndotl * sunVis * wf16(1.15)) + skyAmbient * wf16(1.15);',
    );
    expect(WATER_SHADER_WGSL).not.toContain('wf16(0.15) + wf16(0.85) * sunVis');

    // 2. Kind-scaled multi-frequency shoreline breakup + bank horizon occlusion eliminate solid
    // 2-px shoreline stripes and 1-px sky-probe contact hairlines on calm inland ponds.
    expect(WATER_SHADER_WGSL).toContain('let shoreKindGain = select(');
    expect(WATER_SHADER_WGSL).toContain('let shorePatch = wf16(textureSampleLevel(');
    expect(WATER_SHADER_WGSL).toContain('let shoreLace = wf16(textureSampleLevel(');
    expect(WATER_SHADER_WGSL).toContain('let innerFade = smoothstep(0.015, 0.12, depthM);');
    expect(WATER_SHADER_WGSL).toContain(
      'let shoreHorizonOcc = smoothstep(wf16(0.02), wf16(0.26), wf16(min(depthM, 1.0)));',
    );
    expect(WATER_SHADER_WGSL).not.toContain('foamNoise + shoreBand * wf16(0.44)');

    // 3. Soft mip-biased capillary ripples, calm prepass normals, and 4-tap dry-rejecting SSR filter
    // eliminate rotated value-noise waffle & quarter-trace crosshatch dither on calm water.
    expect(WATER_SHADER_WGSL).toContain('let mip1 = min(mip + 0.90, 6.0);');
    expect(WATER_SHADER_WGSL).toContain(
      'let calmScale = 0.45 + 0.55 * max(prepassKind, clamp(speed * 0.4, 0.0, 1.0));',
    );
    expect(WATER_SHADER_WGSL).toContain('fn sampleSmoothWaterReflection(');
    expect(WATER_SHADER_WGSL).toContain(
      'let reflUv = clamp(screenUv + vec2<f32>(N.xy) * 0.006, vec2<f32>(0.0), vec2<f32>(1.0));',
    );
    expect(WATER_SHADER_WGSL).toContain(
      'reflCol = wvec3(sampleSmoothWaterReflection(reflUv, vec3<f32>(R), baseRough, invInternal));',
    );
  });

  it('enables shader-f16 conditionally, declares VERTEX|FRAGMENT dependency fence visibility, and precomputes Gerstner wave constants', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 0x04, COPY_DST: 0x08 });
    try {
      const makeDevice = (hasF16: boolean) => {
        const shaderCodes: string[] = [];
        const bglLayouts: Array<{
          label?: string;
          entries: Array<{ binding: number; visibility: number }>;
        }> = [];
        const device = {
          limits: { maxTextureArrayLayers: 16 },
          features: new Set(hasF16 ? ['shader-f16'] : []),
          createSampler: vi.fn(() => ({}) as GPUSampler),
          createBindGroupLayout: vi.fn(
            (desc: { label?: string; entries: Array<{ binding: number; visibility: number }> }) => {
              bglLayouts.push(desc);
              return {} as GPUBindGroupLayout;
            },
          ),
          createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
          createShaderModule: vi.fn((desc: { label?: string; code: string }) => {
            if (desc.label === 'water') shaderCodes.push(desc.code);
            return {} as GPUShaderModule;
          }),
          createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
          createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
          createTexture: vi.fn(() => ({
            createView: () => ({}) as GPUTextureView,
            destroy: vi.fn(),
          })),
          createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
          queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
        } as unknown as GPUDevice;
        return { device, shaderCodes, bglLayouts };
      };

      const noF16 = makeDevice(false);
      const passNoF16 = createWaterPass({ cacheCapacity: 4 });
      await passNoF16.init(noF16.device, ring);
      expect(noF16.shaderCodes[0]?.startsWith('enable f16;\n')).toBe(false);
      expect(noF16.shaderCodes[0]).toContain('alias wf16 = f32;');
      expect(noF16.shaderCodes[0]).toContain('instIdx == 0u && vi == 0u');
      expect(noF16.shaderCodes[0]).toContain('sqrtKSpeed');
      const mainBgl = noF16.bglLayouts.find((l) => l.label === 'water');
      const depthBgl = noF16.bglLayouts.find((l) => l.label === 'water.depth');
      expect(mainBgl?.entries.find((e) => e.binding === 5)?.visibility).toBe(1 | 2);
      expect(mainBgl?.entries.find((e) => e.binding === 6)?.visibility).toBe(1 | 2);
      expect(depthBgl?.entries.find((e) => e.binding === 0)?.visibility).toBe(1 | 2);
      passNoF16.destroy();

      const withF16 = makeDevice(true);
      const passWithF16 = createWaterPass({ cacheCapacity: 4 });
      await passWithF16.init(withF16.device, ring);
      expect(withF16.shaderCodes[0]?.startsWith('enable f16;\n')).toBe(true);
      expect(withF16.shaderCodes[0]).toContain('alias wf16 = f16;');
      expect(withF16.shaderCodes[0]).toContain('alias wvec3 = vec3<f16>;');
      passWithF16.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('includes altitude-gated flying multi-scale swells, shallow-turquoise to deep-cobalt bathymetry, Fresnel sparkle, and wind whitecaps', () => {
    expect(WATER_SHADER_WGSL).toContain('let camAboveWater = max(-camRelPos.z, 0.0);');
    expect(WATER_SHADER_WGSL).toContain(
      'let flyFactor = select(0.0, smoothstep(40.0, 320.0, camAboveWater), W_CAN_FLY);',
    );
    expect(WATER_SHADER_WGSL).toContain('3.0 * worldCoord.x - 2.0 * worldCoord.y');
    expect(WATER_SHADER_WGSL).toContain('let d16 = wf16(min(depthM, 64.0));');
    expect(WATER_SHADER_WGSL).toContain('deepBasin = f32(smoothstep(wf16(5.5), wf16(34.0), d16));');
    expect(WATER_SHADER_WGSL).toContain(
      'let sparkleRough = max(0.032, min(baseRough * 0.65, 0.09));',
    );
    expect(WATER_SHADER_WGSL).toContain('let windDrive = smoothstep(2.0, 10.5, windSpeed)');
  });

  it('culls pure O’Neill Option B window-strip water tiles, packs oneillWindow uniforms, and suppresses window underwater fog', async () => {
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 64,
      STORAGE: 128,
      VERTEX: 32,
      INDEX: 16,
      COPY_DST: 8,
    });
    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 4,
      COPY_DST: 2,
      RENDER_ATTACHMENT: 16,
    });
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    try {
      const bandedRing: RingSpec = {
        ...ring,
        radiusM: 3_200,
        widthM: 32_000,
        circumferenceM: 20_480,
        ends: 'caps',
        bands: 6,
        generator: 'oneill-banded-v1',
      };
      const optionARing: RingSpec = {
        ...bandedRing,
        bands: 1,
        generator: 'oneill-habitat-v1',
      };
      const writtenParams: Float32Array[] = [];
      const device = {
        limits: { maxTextureArrayLayers: 128 },
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
        createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createTexture: vi.fn(() => ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: {
          writeBuffer: vi.fn(
            (_buf: GPUBuffer, _off: number, src: ArrayBufferView | ArrayBuffer) => {
              if (src instanceof Float32Array && src.length === 32) {
                writtenParams.push(new Float32Array(src));
              }
            },
          ),
          writeTexture: vi.fn(),
        },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ cacheCapacity: 16 });
      await pass.init(device, bandedRing);

      // Strip 0 Land tile at ts = 52 (s = 3,328..3,392 m, p = 0.4875..0.4969 < 0.5)
      // Straddling tile at ts = 53 (s = 3,392..3,456 m, crosses p = 0.5 at 3,413.33 m)
      // Pure Strip 1 Window tile at ts = 60 (s = 3,840..3,904 m, p = 0.5625..0.5719 >= 0.5)
      pass.upsertTile(
        generateSyntheticWaterTile(
          bandedRing,
          'w:banded',
          { level: 0, ts: 52, tu: 0 },
          'stormy-sea',
        ),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(
          bandedRing,
          'w:banded',
          { level: 0, ts: 53, tu: 0 },
          'stormy-sea',
        ),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(
          bandedRing,
          'w:banded',
          { level: 0, ts: 60, tu: 0 },
          'stormy-sea',
        ),
      );

      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;

      // View from ts0 = 51 (s = 3,264 m) looking along +s across all 3 tiles:
      // land (52) & boundary (53) draw; pure window tile (60) is culled on CPU!
      pass.encode({
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        timeS: 1,
        quality: 'medium',
        ring: bandedRing,
        origin: { absS: 51 * 64, u: 0 },
        view: { ts0: 51, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.1, fovRad: 1.2, timeS: 1 },
      } as unknown as WaterFrameContext);
      expect(pass.stats.drawnTiles).toBe(2);
      const bandedP = writtenParams.at(-1);
      expect(bandedP?.[28]).toBeCloseTo(3, 5);
      expect(bandedP?.[29]).toBeCloseTo(3 / 20_480, 7);
      expect(bandedP?.[30]).toBeCloseTo(((51 * 64) / 20_480) * 3, 5);

      // Submerged camera inside Window Strip 1 (ts0 = 60, h = -2 m) must NOT trigger underwater fog!
      pass.encode({
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        timeS: 2,
        quality: 'medium',
        ring: bandedRing,
        origin: { absS: 60 * 64, u: 0 },
        view: { ts0: 60, s: 16, u: 0, h: -2, yaw: 0, pitch: 0, fovRad: 1.2, timeS: 2 },
      } as unknown as WaterFrameContext);
      expect(pass.stats.underwaterDepthM).toBe(0);

      // Submerged camera inside Land Strip 0 (ts0 = 52, h = -2 m) DOES trigger underwater fog!
      pass.encode({
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        timeS: 3,
        quality: 'medium',
        ring: bandedRing,
        origin: { absS: 52 * 64, u: 0 },
        view: { ts0: 52, s: 16, u: 0, h: -2, yaw: 0, pitch: 0, fovRad: 1.2, timeS: 3 },
      } as unknown as WaterFrameContext);
      expect(pass.stats.underwaterDepthM).toBeGreaterThan(0);

      // Option A (bands = 1): all 3 tiles draw and oneillWindow stays strictly zero!
      pass.setRing(optionARing);
      pass.upsertTile(
        generateSyntheticWaterTile(
          optionARing,
          'w:optA',
          { level: 0, ts: 52, tu: 0 },
          'stormy-sea',
        ),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(
          optionARing,
          'w:optA',
          { level: 0, ts: 53, tu: 0 },
          'stormy-sea',
        ),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(
          optionARing,
          'w:optA',
          { level: 0, ts: 60, tu: 0 },
          'stormy-sea',
        ),
      );
      pass.encode({
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        timeS: 4,
        quality: 'medium',
        ring: optionARing,
        origin: { absS: 51 * 64, u: 0 },
        view: { ts0: 51, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.1, fovRad: 1.2, timeS: 4 },
      } as unknown as WaterFrameContext);
      expect(pass.stats.drawnTiles).toBe(3);
      const optAP = writtenParams.at(-1);
      expect(optAP?.[28]).toBe(0);
      expect(optAP?.[29]).toBe(0);
      expect(optAP?.[30]).toBe(0);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('enforces power-free capillary glint + HDR cap, exposes usingF16, freezes waves under reducedMotion, and tracks waitForPendingPipelines', async () => {
    expect(WATER_HDR_CAP).toBe(6.0);
    expect(WATER_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(WATER_SHADER_F16_WGSL).toContain('alias wf16 = f16;');
    expect(WATER_SHADER_WGSL.startsWith('enable f16;\n')).toBe(false);
    for (const wgsl of [WATER_SHADER_WGSL, WATER_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('const WATER_HDR_CAP: f32 = 6.0;');
      expect(wgsl).toContain('fn waterHdrClamp(rgb: vec3<f32>) -> vec3<f32>');
      expect(wgsl).toContain(
        'let sunVisF = select(0.0, min(frame.sunDir.w, 1.0), frame.sunDir.w >= 0.0);',
      );
      expect(wgsl).toContain('vec3<f32>(64.0)');
      expect(wgsl).toContain('capGlint');
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(?:dpdx|dpdy|fwidth)\s*\(/);
    }

    // Runs cleanly with ZERO global WebGPU enum stubs (safe numeric bitflag fallbacks).
    vi.unstubAllGlobals();
    try {
      const writtenParams: Float32Array[] = [];
      let paramsBufTag: unknown = null;
      const deferredResolves: Array<(p: GPURenderPipeline) => void> = [];
      let initDone = false;
      const device = {
        features: new Set<string>(['shader-f16']),
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(() => {
          if (!initDone) return Promise.resolve({} as GPURenderPipeline);
          return new Promise<GPURenderPipeline>((resolve) => {
            deferredResolves.push(resolve);
          });
        }),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: () => ({}) as GPUTextureView,
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn((desc: GPUBufferDescriptor) => {
          const buf = { destroy: vi.fn() } as unknown as GPUBuffer;
          if (desc.label === 'water.params') paramsBufTag = buf;
          return buf;
        }),
        queue: {
          writeBuffer: vi.fn((buf: unknown, _off: number, data: ArrayBufferView | ArrayBuffer) => {
            if (buf === paramsBufTag) {
              const f32 = ArrayBuffer.isView(data)
                ? new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
                : new Float32Array(data);
              writtenParams.push(new Float32Array(f32));
            }
          }),
          writeTexture: vi.fn(),
        },
      } as unknown as GPUDevice;

      const pass = createWaterPass({
        cacheCapacity: 4,
        windWaveGain: 1.75,
        reducedMotion: true,
      });
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      expect(pass.reducedMotion).toBe(true);
      await pass.init(device, ring);
      initDone = true;
      expect(pass.usingF16).toBe(true);
      expect(pass.lastUsedF16).toBe(true);
      expect(pass.pendingSpecializedPipelineCount).toBe(0);

      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'w:rm', { level: 0, ts: 0, tu: 0 }, 'stormy-sea'),
      );
      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;
      const makeCtx = (timeS: number): WaterFrameContext =>
        ({
          encoder,
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1280,
          height: 720,
          timeS,
          quality: 'high',
          ring,
          origin: { absS: 0, u: 0 },
          view: { ts0: 0, s: 10, u: 0, h: 12, yaw: 0, pitch: -0.2, fovRad: 1.2, timeS },
        }) as unknown as WaterFrameContext;

      // 1. Reduced motion freezes windWaveGain (p[11]) and timeS (p[15]) at 0 across advancing timeS,
      //    skips redundant steady-state uniform uploads (0 bytes on frame 2), and triggers tracked async compiles.
      pass.encode(makeCtx(18.5));
      expect(pass.lastUploadedBytes).toBe(128);
      pass.encode(makeCtx(78.5));
      expect(pass.lastUploadedBytes).toBe(0);
      expect(writtenParams).toHaveLength(1);
      const frozen = writtenParams.at(-1);
      expect(frozen?.[11]).toBe(0);
      expect(frozen?.[15]).toBe(0);
      expect(pass.pendingSpecializedPipelineCount).toBeGreaterThanOrEqual(1);

      const waitPromise = pass.waitForPendingPipelines();
      for (const resolve of deferredResolves.splice(0)) resolve({} as GPURenderPipeline);
      await waitPromise;
      expect(pass.pendingSpecializedPipelineCount).toBe(0);

      // 2. Disabling reducedMotion restores configured windWaveGain (1.75) and live timeS.
      pass.setReducedMotion(false);
      expect(pass.reducedMotion).toBe(false);
      pass.encode(makeCtx(24.25));
      expect(pass.lastUploadedBytes).toBe(128);
      const live = writtenParams.at(-1);
      expect(live?.[11]).toBeCloseTo(1.75, 5);
      expect(live?.[15]).toBeCloseTo(24.25, 4);

      // 3. Defaulted O'Neill Option B (`oneill-banded-v1` omitted / NaN `bands`) resolves to 3 pairs,
      //    while open rings and Option A (`bands <= 1`) stay 0.
      const defaultBanded = {
        ...ring,
        circumferenceM: 20_480,
        ends: 'caps' as const,
        generator: 'oneill-banded-v1',
        bands: undefined,
      } as unknown as RingSpec;
      const nanBanded = {
        ...defaultBanded,
        bands: Number.NaN,
      } as unknown as RingSpec;
      const optARing = {
        ...defaultBanded,
        bands: 1,
        generator: 'oneill-solid-v1',
      } as unknown as RingSpec;
      expect(waterOneillBandPairCount(ring)).toBe(0);
      expect(waterOneillBandPairCount(null)).toBe(0);
      expect(waterOneillBandPairCount(optARing)).toBe(0);
      expect(waterOneillBandPairCount(defaultBanded)).toBe(3);
      expect(waterOneillBandPairCount(nanBanded)).toBe(3);

      // Encode on defaulted Option B ring: packs oneillWindow.x = 3 cleanly!
      pass.setRing(defaultBanded);
      pass.upsertTile(
        generateSyntheticWaterTile(
          defaultBanded,
          'w:optb',
          { level: 0, ts: 0, tu: 0 },
          'stormy-sea',
        ),
      );
      pass.encode({
        ...makeCtx(25.0),
        ring: defaultBanded,
      });
      expect(writtenParams.at(-1)?.[28]).toBe(3);

      pass.destroy();
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      expect(pass.lastUploadedBytes).toBe(0);
      expect(pass.pendingSpecializedPipelineCount).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('packs worldNormal/foamInfo varyings in f16, fuses macro-swell log2 & exp2, returns wvec3 from SSR filter, and preserves binary16/FTZ parity (#736)', () => {
    for (const wgsl of [WATER_SHADER_WGSL, WATER_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('@location(3) worldNormal: wvec3,');
      expect(wgsl).toContain('@location(4) foamInfo: wvec4,');
      // High-precision positions, depths, and O'Neill strip phase remain strictly f32.
      expect(wgsl).toContain('@location(0) camRelAndAct: vec4<f32>,');
      expect(wgsl).toContain('@location(1) worldCoordInfo: vec4<f32>,');
      expect(wgsl).toContain('@location(2) flowDepthCov: vec4<f32>,');
      expect(wgsl).toContain('oneillBandPhase: f32,');
      expect(wgsl).toContain(
        'let mipB = clamp(baseMip - 1.4594316, 0.0, mix(4.0, mix(2.8, 5.0, distMipRelax), flyFactor));',
      );
      expect(wgsl).toContain('const WATER_LOG2E: f32 = 1.44269504;');
      expect(wgsl).toContain(
        'transmittance = wvec3(exp2(-absorption * (optDepth * WATER_LOG2E)));',
      );
      expect(wgsl).toContain(') -> wvec3 {');
      expect(wgsl).toContain('let invWSum = wf16(1.0) / wSum;');
      expect(wgsl).toContain('edge > 0.92');
      expect(wgsl).toContain('if (distM < 260.0 && ndoth > 0.65)');
      expect(wgsl).not.toMatch(/\b\d+(?:\.\d+)?h\b/);

      // `shoreKindGain` is deferred inside `if (depthM < shoreMaxDepth)` to skip deep-ocean pixels.
      const shoreIfIdx = wgsl.indexOf('if (depthM < shoreMaxDepth) {');
      const shoreGainIdx = wgsl.indexOf('let shoreKindGain = select(');
      expect(shoreIfIdx).toBeGreaterThan(-1);
      expect(shoreGainIdx).toBeGreaterThan(shoreIfIdx);
    }

    const f16 = (x: number): number => {
      const f = Math.fround(x);
      const buf = new ArrayBuffer(4);
      new Float32Array(buf)[0] = f;
      const bits = new Uint32Array(buf)[0] ?? 0;
      const sign = (bits >>> 31) & 1;
      const exp = ((bits >>> 23) & 0xff) - 127;
      const mant = bits & 0x7fffff;
      if (exp > 15) return sign ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
      if (exp < -14) return sign ? -0 : 0;
      const val = (1 + Math.round(mant / 8192) / 1024) * 2 ** exp;
      return sign ? -val : val;
    };
    const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
    const smoothstep = (e0: number, e1: number, x: number) => {
      const t = clamp((x - e0) / (e1 - e0), 0, 1);
      return t * t * (3 - 2 * t);
    };
    const smoothstepH = (e0: number, e1: number, x: number) => {
      const t = f16(clamp(f16(f16(x - e0) / f16(e1 - e0)), 0, 1));
      return f16(f16(t * t) * f16(f16(3) - f16(f16(2) * t)));
    };

    // 1. Exactness of single-log2 macro-swell mipB & exp2 Beer-Lambert + capGlint cone gate.
    expect(0.65 ** 32 * 1.35).toBeLessThan(2e-6);
    let seed = 0x736a7e1f;
    const next01 = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    let maxMipErr = 0;
    let maxExpErr = 0;
    let maxEdgeErr = 0;
    let maxMacroErr = 0;
    for (let i = 0; i < 2000; i++) {
      const distM = 55.0 + next01() * 5945.0;
      const flyFactor = next01();
      const mipScale = 1.0 + (0.52 - 1.0) * flyFactor;
      const baseMip = Math.log2(Math.max(distM * 0.0022 * mipScale, 1e-4));
      const mipHi = 4.0 + (2.8 - 4.0) * flyFactor;
      const mipRef = clamp(Math.log2(Math.max(distM * 0.0008 * mipScale, 1e-4)), 0, mipHi);
      const mipFast = clamp(baseMip - 1.4594316, 0, mipHi);
      maxMipErr = Math.max(maxMipErr, Math.abs(mipRef - mipFast));

      const x = next01() * 12.0;
      const expRef = Math.exp(-x);
      const expFast = 2 ** (-x * Math.fround(Math.LOG2E));
      maxExpErr = Math.max(maxExpErr, Math.abs(expRef - expFast));

      const uvx = next01();
      const uvy = next01();
      const edge32 = Math.max(Math.abs(uvx - 0.5), Math.abs(uvy - 0.5)) * 2.0;
      const inB32 = 1.0 - smoothstep(0.92, 1.0, edge32);
      const inB16 = edge32 > 0.92 ? f16(1.0 - smoothstep(0.92, 1.0, edge32)) : f16(1.0);
      expect(Number.isFinite(inB16)).toBe(true);
      maxEdgeErr = Math.max(maxEdgeErr, Math.abs(inB32 - inB16));

      const depthM = i < 20 ? 1e5 : next01() * 40.0;
      const act = next01();
      const kindScale = i % 4 === 0 ? 1.0 : 0.42;
      const dm32 = 0.25 + 0.75 * smoothstep(0.0, 4.0, Math.max(depthM, 0.0));
      const fc32 = 1.0 - (0.35 + (0.12 - 0.35) * flyFactor) * smoothstep(2200.0, 4800.0, distM);
      const ag32 = 1.0 + 0.65 * flyFactor;
      const ma32 = act * (0.08 + 0.2 * kindScale) * dm32 * fc32 * ag32;

      const dm16 = f16(
        f16(0.25) +
          f16(f16(0.75) * smoothstepH(f16(0), f16(4), f16(Math.min(Math.max(depthM, 0), 8)))),
      );
      const flyH = f16(flyFactor);
      const fc16 = f16(
        f16(1) -
          f16(
            f16(f16(0.35) + f16(f16(0.12 - 0.35) * flyH)) * f16(smoothstep(2200.0, 4800.0, distM)),
          ),
      );
      const ag16 = f16(f16(1) + f16(f16(0.65) * flyH));
      const ma16 = f16(
        f16(f16(f16(f16(act) * f16(f16(0.08) + f16(f16(0.2) * f16(kindScale)))) * dm16) * fc16) *
          ag16,
      );
      expect(Number.isFinite(ma16)).toBe(true);
      maxMacroErr = Math.max(maxMacroErr, Math.abs(ma32 - ma16));
    }
    expect(maxMipErr).toBeLessThan(1e-6);
    expect(maxExpErr).toBeLessThan(1e-6);
    expect(maxEdgeErr).toBeLessThan(1e-3);
    expect(maxMacroErr).toBeLessThan(2e-3);
  });

  it('wires still-water deep-winter ice through season-look helpers in both f32 and f16 water WGSL (#5212)', () => {
    for (const src of [WATER_SHADER_WGSL, WATER_SHADER_F16_WGSL]) {
      expect(src).toContain('fn waterIceDriveW() -> f32');
      expect(src).toContain('fn waterIceFactorW(');
      expect(src).toContain('seasonSnowOnFlat(1.0, 0.0)');
      expect(src).toContain('seasonLeaf()');
      expect(src).toContain('seasonSnowLineM(0.0)');
      expect(src).toContain('kindId != 2u');
      expect(src).toContain('kindId == 2u && frame.season.z > WATER_ICE_SNOW_LO');
      expect(src).toContain('kindIdFs == 2u && frame.season.z > WATER_ICE_SNOW_LO');
      expect(src).toContain('iceCover < 0.999');
    }
  });

  it('specializes W_HAS_ICE via SeasonLook in prepass and single-pipeline lit passes (#5376)', async () => {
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
      const descs: GPURenderPipelineDescriptor[] = [];
      const device = {
        limits: { maxTextureArrayLayers: 16 },
        features: new Set<string>(),
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => {
          descs.push(desc);
          return {} as GPURenderPipeline;
        }),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: vi.fn(() => ({}) as GPUTextureView),
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ initialQuality: 'high' });
      await pass.init(device, ring);
      pass.setUnderwaterDepth(0);
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:n', { level: 0, ts: 0, tu: 0 }, 'river-bend'),
      );
      pass.prepareFrameUniforms(ring, emptyViewState(), 1, 'high', {
        season: { ...createSeasonLook(), snow: 0 },
      });
      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          setVertexBuffer: vi.fn(),
          setIndexBuffer: vi.fn(),
          drawIndexed: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;
      const ctx = {
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        reflectionView: {} as GPUTextureView,
        width: 1280,
        height: 720,
        quality: 'high' as const,
        timeS: 1,
        ring,
        origin: { absS: 0, u: 0, h: 12 },
        view: { ts0: 0, s: 10, u: 32, h: 12, yaw: 0, pitch: 0, fovRad: 1.4 },
      } as unknown as WaterFrameContext;

      const startNonWinter = descs.length;
      pass.encode(ctx);
      expect(descs.length - startNonWinter).toBe(1);
      expect(descs[startNonWinter]?.vertex.constants).toMatchObject({ W_HAS_ICE: 0 });
      expect(descs[startNonWinter]?.fragment?.constants).toMatchObject({ W_HAS_ICE: 0 });

      pass.setSeasonLook({ ...createSeasonLook(), snow: 0.9 });
      const startWinter = descs.length;
      pass.encode({ ...ctx, frameSeq: 2 } as unknown as WaterFrameContext);
      expect(descs.length - startWinter).toBe(1);
      expect(descs[startWinter]?.vertex.constants).toMatchObject({ W_HAS_ICE: 1 });
      expect(descs[startWinter]?.fragment?.constants).toMatchObject({ W_HAS_ICE: 1 });
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('specializes low-tier & far-tier 4-LOD meshes (including stride-8 8x8) and low/distance WGSL fast paths (#6177)', async () => {
    for (const src of [WATER_SHADER_WGSL, WATER_SHADER_F16_WGSL]) {
      expect(src).toContain('let speed = select(0.0, sqrt(flowSq), flowSq > 1e-8);');
      expect(src).toContain(
        'let crestMask = select(wf16(0.0), wf16(smoothstep(0.55, 1.0, crest)), hasWave);',
      );
      expect(src).toContain('if (isHero && vsDistSq <= 57600.0 && kindId <= 2u) {');
      expect(src).toContain('if (isHero && flyFactor > 0.001 && distM < 2200.0) {');
      expect(src).toContain('let microCutoff = select(72.0, 110.0, isHero);');
      expect(src).toContain('if (optDepth * minAbs < 5.6) {');
      expect(src).toContain('if (distM < select(320.0, 1200.0, isHero)) {');
      expect(src).toContain('if (isHero && distM < 450.0) {');
      expect(src).toContain('if (isHero || distM < 110.0) {');
      expect(src).toContain('if (isHero && flyFactor > 0.001) {');
    }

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
      let instanceBufRef: GPUBuffer | null = null;
      let latestInstances = new Float32Array(0);
      const drawCalls: Array<{ indexCount: number; instanceCount: number; firstInstance: number }> =
        [];
      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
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
              drawCalls.push({ indexCount, instanceCount, firstInstance });
            },
          ),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;
      const device = {
        limits: { maxTextureArrayLayers: 32 },
        features: new Set<string>(),
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: vi.fn(() => ({}) as GPUTextureView),
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn((desc: GPUBufferDescriptor) => {
          const buf = { destroy: vi.fn() } as unknown as GPUBuffer;
          if (desc.label === 'water.instances') instanceBufRef = buf;
          return buf;
        }),
        queue: {
          writeBuffer: vi.fn(
            (
              buf: unknown,
              _off: number,
              src: ArrayBufferView | ArrayBuffer,
              byteOffset = 0,
              byteLength?: number,
            ) => {
              if (buf === instanceBufRef && src instanceof ArrayBuffer) {
                latestInstances = new Float32Array(
                  src.slice(
                    byteOffset,
                    byteLength !== undefined ? byteOffset + byteLength : undefined,
                  ),
                );
              }
            },
          ),
          writeTexture: vi.fn(),
        },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ initialQuality: 'low', cacheCapacity: 16 });
      await pass.init(device, ring);
      pass.setUnderwaterDepth(0);

      // Low-tier scene with:
      // - ts=0 river-bend (< 128 m mixed) -> 65x65 (26,112 indices)
      // - ts=2 glow-marsh (128 m mixed, >= 128 m) -> 32x32 (6,912 indices, vertexStepM = 2)
      // - ts=1 stormy-sea (64 m open, >= 64 m) -> 16x16 (1,920 indices)
      // - ts=15 stormy-sea (960 m open, >= 700 m) -> 8x8 farCoarse (576 indices)
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'river-bend'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 2, tu: 0 }, 'glow-marsh'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 1, tu: 0 }, 'stormy-sea'),
      );
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 15, tu: 0 }, 'stormy-sea'),
      );

      const ctx = {
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1367,
        height: 854,
        quality: 'low' as const,
        timeS: 1,
        frameSeq: 1,
        ring,
        origin: { absS: 0, u: 0, h: 12 },
        view: { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.05, fovRad: 1.0 },
      } as unknown as WaterFrameContext;
      pass.encode(ctx);
      expect(drawCalls).toEqual([
        { indexCount: 26112, instanceCount: 1, firstInstance: 0 },
        { indexCount: 6912, instanceCount: 1, firstInstance: 1 },
        { indexCount: 1920, instanceCount: 1, firstInstance: 2 },
        { indexCount: 576, instanceCount: 1, firstInstance: 3 },
      ]);
      // Instance 1 is the >= 128 m mixed tile on 32x32 grid -> vertexStepM = 2 m.
      expect(latestInstances[8 + 7]).toBe(2);
      // Instance 3 is the >= 700 m open sea on 8x8 grid -> vertexStepM = 8 m.
      expect(latestInstances[24 + 7]).toBe(8);

      // Switching to high promotes ts=2 (128 m < 260 m) & ts=1 (64 m < 96 m) back to 65x65,
      // ts=15 (960 m <= 1800 m) to 16x16, and > 1800 m open water (ts=32 -> 2048 m) to 8x8 farCoarse.
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 32, tu: 0 }, 'stormy-sea'),
      );
      drawCalls.length = 0;
      pass.encode({ ...ctx, quality: 'high', frameSeq: 2 } as unknown as WaterFrameContext);
      expect(drawCalls).toEqual([
        { indexCount: 26112, instanceCount: 3, firstInstance: 0 },
        { indexCount: 1920, instanceCount: 1, firstInstance: 3 },
        { indexCount: 576, instanceCount: 1, firstInstance: 4 },
      ]);
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('never routes mixed-shoreline tiles to Coarse or FarCoarse beyond 1.8 km (#6314)', async () => {
    for (const isLow of [false, true]) {
      for (const level of [0, 1, 2, 3, 4, 5]) {
        for (const distM of [50, 200, 1000, 2000, 3600, 10000]) {
          const lod = classifyWaterTileLod(
            isLow,
            distM <= 1800,
            level,
            distM * distM,
            false,
            true,
            true,
          );
          expect(lod).not.toBe(WaterTileLod.Coarse);
          expect(lod).not.toBe(WaterTileLod.FarCoarse);
          const midDistM = isLow ? 128 : 260;
          expect(lod).toBe(distM >= midDistM ? WaterTileLod.Mid : WaterTileLod.NearFine);
        }
      }
      expect(classifyWaterTileLod(isLow, false, 5, 10000 * 10000, true, true, true)).toBe(
        WaterTileLod.FarCoarse,
      );
    }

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
      let instanceBufRef: GPUBuffer | null = null;
      let latestInstances = new Float32Array(0);
      const drawCalls: Array<{ indexCount: number; instanceCount: number; firstInstance: number }> =
        [];
      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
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
              drawCalls.push({ indexCount, instanceCount, firstInstance });
            },
          ),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;
      const device = {
        limits: { maxTextureArrayLayers: 32 },
        features: new Set<string>(),
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: vi.fn(() => ({}) as GPUTextureView),
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn((desc: GPUBufferDescriptor) => {
          const buf = { destroy: vi.fn() } as unknown as GPUBuffer;
          if (desc.label === 'water.instances') instanceBufRef = buf;
          return buf;
        }),
        queue: {
          writeBuffer: vi.fn(
            (
              buf: unknown,
              _off: number,
              src: ArrayBufferView | ArrayBuffer,
              byteOffset = 0,
              byteLength?: number,
            ) => {
              if (buf === instanceBufRef && src instanceof ArrayBuffer) {
                latestInstances = new Float32Array(
                  src.slice(
                    byteOffset,
                    byteLength !== undefined ? byteOffset + byteLength : undefined,
                  ),
                );
              }
            },
          ),
          writeTexture: vi.fn(),
        },
      } as unknown as GPUDevice;

      for (const quality of ['high', 'low'] as const) {
        const pass = createWaterPass({
          initialQuality: quality,
          cacheCapacity: 8,
          farFadeStartM: 18000,
          farFadeEndM: 20000,
        });
        await pass.init(device, ring);
        pass.setUnderwaterDepth(0);
        // Distant L4 (1024 m) and L5 (2048 m) mixed-shoreline tiles stay on 32x32 Mid (6,912 indices),
        // never dropping onto stride-4 Coarse (1,920) or stride-8 FarCoarse (576).
        pass.upsertTile(
          generateSyntheticWaterTile(ring, 'r:w', { level: 4, ts: 8, tu: 0 }, 'river-bend'),
        );
        pass.upsertTile(
          generateSyntheticWaterTile(ring, 'r:w', { level: 5, ts: 5, tu: 0 }, 'river-bend'),
        );
        drawCalls.length = 0;
        const ctx = {
          encoder,
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1280,
          height: 720,
          quality,
          timeS: 1,
          frameSeq: 1,
          ring,
          origin: { absS: 0, u: 0, h: 600 },
          view: { ts0: 0, s: 0, u: 0, h: 600, yaw: 0, pitch: -0.05, fovRad: 1.0 },
        } as unknown as WaterFrameContext;
        pass.encode(ctx);
        expect(drawCalls).toEqual([{ indexCount: 6912, instanceCount: 2, firstInstance: 0 }]);
        expect(latestInstances[7]).toBe(32);
        expect(latestInstances[8 + 7]).toBe(64);
        pass.destroy();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('skips stationary motion passes and encodes water motion / reactive MRT cleanly during flight (#6280)', async () => {
    expect(WATER_SHADER_WGSL).toContain('fn vsMotion(');
    expect(WATER_SHADER_WGSL).toContain('fn fsMotion(');
    expect(WATER_SHADER_WGSL).toContain('fn fsReactive(');
    expect(WATER_SHADER_WGSL).toContain('fn fsMotionReactive(');
    expect(WATER_SHADER_F16_WGSL).toContain('fn fsMotionReactive(');

    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
    });
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUTextureUsage', { COPY_DST: 2, TEXTURE_BINDING: 4 });
    try {
      const labels: string[] = [];
      const rp = {
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        setVertexBuffer: vi.fn(),
        setIndexBuffer: vi.fn(),
        drawIndexed: vi.fn(),
        draw: vi.fn(),
        end: vi.fn(),
      };
      const encoder = {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          labels.push(desc.label ?? '');
          return rp;
        }),
      } as unknown as GPUCommandEncoder;
      const device = {
        limits: { maxTextureArrayLayers: 16 },
        createSampler: vi.fn(() => ({}) as GPUSampler),
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createTexture: vi.fn(() => ({
          createView: vi.fn(() => ({}) as GPUTextureView),
          destroy: vi.fn(),
        })),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
      } as unknown as GPUDevice;

      const pass = createWaterPass({ cacheCapacity: 4 });
      await pass.init(device, ring);
      pass.setUnderwaterDepth(0);
      pass.upsertTile(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'stormy-sea'),
      );

      const motionView = { id: 'motion' } as unknown as GPUTextureView;
      const reactiveView = { id: 'reactive' } as unknown as GPUTextureView;
      const mkWaterCtx = (s: number, seq: number, includeReactive = false) =>
        ({
          encoder,
          frameUniforms: {} as GPUBuffer,
          colorView: { id: 'c' } as unknown as GPUTextureView,
          depthView: { id: 'd' } as unknown as GPUTextureView,
          width: 1280,
          height: 720,
          quality: 'high',
          timeS: 1,
          frameSeq: seq,
          ring,
          origin: { absS: 0, u: 0, h: 20 },
          view: { ts0: 0, s, u: 0, h: 20, yaw: 0, pitch: -0.2, fovRad: 1.0 },
          targets: { internalWidth: 1280, internalHeight: 720, views: { motion: motionView } },
          ...(includeReactive ? { reactiveView } : {}),
        }) as unknown as WaterFrameContext;

      // Frame 1 (initial): writes motion + lit water.
      pass.encode(mkWaterCtx(0, 1, false));
      expect(labels).toEqual(['water.motion.depth', 'water']);

      // Frame 2 (stationary, no reactive): skips water.motion completely -> 0 extra pass bandwidth!
      labels.length = 0;
      pass.encode(mkWaterCtx(0, 2, false));
      expect(labels).toEqual(['water']);

      // Frame 3 (stationary + reactive): writes ONLY water.reactive.depth.
      labels.length = 0;
      pass.encode(mkWaterCtx(0, 3, true));
      expect(labels).toEqual(['water.reactive.depth', 'water']);

      // Frame 4 (moving + reactive): fuses motion + reactive in single MRT pass!
      labels.length = 0;
      pass.encode(mkWaterCtx(45, 4, true));
      expect(labels).toEqual(['water.motionReactive.depth', 'water']);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
