import type { RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { DiggingPass } from './pass.ts';
import type { DigChunkMesh } from './types.ts';

function fakeMesh(minS = 0, maxS = 16, minU = 0, maxU = 16, minH = 0, maxH = 8): DigChunkMesh {
  return {
    positions: new Float32Array(9),
    normals: new Int8Array(12),
    materials: new Uint8Array(3),
    indices: new Uint32Array([0, 1, 2]),
    vertexCount: 3,
    indexCount: 3,
    bounds: { minS, minU, minH, maxS, maxU, maxH },
  };
}

describe('DiggingPass lifecycle and option guards', () => {
  it('sanitizes non-finite constructor options, ignores non-finite origins, and destroys previous GPU buffers on re-init', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    };
    try {
      const pass = new DiggingPass({
        maxChunks: Number.NaN,
        maxVertexBytes: -20,
        maxIndexBytes: 3,
        maxUploadsPerFrame: Number.NaN,
        uploadSliceMs: Number.NaN,
      });

      pass.enqueueChunk('bad-origin', { ts0: Number.NaN, s: 0, u: 0, h: 0 }, fakeMesh());
      expect(pass.stats.pendingUploads).toBe(0);
      pass.enqueueChunk('good-origin', { ts0: 0, s: 1, u: 2, h: 3 }, fakeMesh());
      expect(pass.stats.pendingUploads).toBe(1);

      const created: Array<{ label: string; destroyed: boolean }> = [];
      const mockDevice = {
        createBuffer: (desc: { label?: string }) => {
          const rec = { label: desc.label ?? 'buf', destroyed: false };
          created.push(rec);
          return {
            destroy() {
              rec.destroyed = true;
            },
          };
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipeline: () => ({}),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      await pass.init(mockDevice, {} as RingSpec);
      const firstBatch = created.slice();
      expect(firstBatch).toHaveLength(4);
      expect(firstBatch.every((b) => !b.destroyed)).toBe(true);

      // Re-init must destroy all 4 prior GPU buffers (vertex atlas, index atlas, palette, instance).
      await pass.init(mockDevice, {} as RingSpec);
      expect(firstBatch.every((b) => b.destroyed)).toBe(true);
      const secondBatch = created.slice(4);
      expect(secondBatch).toHaveLength(4);
      expect(secondBatch.every((b) => !b.destroyed)).toBe(true);

      pass.destroy();
      expect(secondBatch.every((b) => b.destroyed)).toBe(true);
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
    }
  });

  it('frustum-culls chunks strictly behind or beside the camera while drawing visible chunks', async () => {
    const prevStage = globalThis.GPUShaderStage;
    const prevUsage = globalThis.GPUBufferUsage;
    const prevVertex = globalThis.GPUBufferUsage?.VERTEX;
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
      VERTEX: prevVertex ?? 0x20,
      INDEX: 0x10,
    };
    try {
      const draws: number[] = [];
      const mockDevice = {
        createBuffer: () => ({ destroy() {} }),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createRenderPipeline: () => ({}),
        createBindGroup: () => ({}),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;
      const makeCtx = (yaw: number, s = 0) =>
        ({
          device: mockDevice,
          encoder: {
            beginRenderPass: () => ({
              setPipeline: vi.fn(),
              setBindGroup: vi.fn(),
              setVertexBuffer: vi.fn(),
              setIndexBuffer: vi.fn(),
              drawIndexed: vi.fn(() => draws.push(1)),
              end: vi.fn(),
            }),
          },
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1920,
          height: 1080,
          quality: 'high',
          timeS: 0,
          dtS: 1 / 60,
          frameIndex: 1,
          frameSeq: undefined,
          origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
          view: { ts0: 0, s, u: 8, h: 6, yaw, pitch: 0, fovRad: 1.0, timeS: 0 },
          ring: debugRing(),
        }) as unknown as HifiFrameContext;

      const pass = new DiggingPass({ maxChunks: 16, maxUploadsPerFrame: 16, uploadSliceMs: 0 });
      await pass.init(mockDevice, debugRing());
      pass.enqueueChunk('in-front', { ts0: 0, s: 40, u: 0, h: 0 }, fakeMesh());
      pass.enqueueChunk('behind', { ts0: 0, s: -80, u: 0, h: 0 }, fakeMesh());

      // Facing +s (yaw = 0): only 'in-front' draws.
      pass.encode(makeCtx(0));
      expect(pass.stats.residentChunks).toBe(2);
      expect(pass.stats.drawnChunks).toBe(1);
      expect(draws).toHaveLength(1);

      // Turning around to face -s (yaw = Math.PI): only 'behind' draws.
      draws.length = 0;
      pass.encode(makeCtx(Math.PI));
      expect(pass.stats.drawnChunks).toBe(1);
      expect(draws).toHaveLength(1);

      // Looking +u away from both: 0 draws and 0 render pass begins.
      draws.length = 0;
      pass.encode(makeCtx(Math.PI * 0.5));
      expect(pass.stats.drawnChunks).toBe(0);
      expect(draws).toHaveLength(0);

      pass.destroy();
    } finally {
      (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
      (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevUsage;
    }
  });
});
