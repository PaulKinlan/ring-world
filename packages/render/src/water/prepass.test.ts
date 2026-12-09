import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { buildTerrainCoarseIndices, buildTerrainGridMesh } from '../terrain/mesh.ts';
import { createWaterPass, type WaterFrameContext } from './pass.ts';
import { generateSyntheticWaterTile } from './synthetic.ts';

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
});
