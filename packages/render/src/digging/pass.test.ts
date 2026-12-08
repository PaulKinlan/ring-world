import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { DiggingPass } from './pass.ts';
import type { DigChunkMesh } from './types.ts';

function fakeMesh(): DigChunkMesh {
  return {
    positions: new Float32Array(9),
    normals: new Int8Array(12),
    materials: new Uint8Array(3),
    indices: new Uint32Array([0, 1, 2]),
    vertexCount: 3,
    indexCount: 3,
    bounds: { minS: 0, minU: 0, minH: 0, maxS: 1, maxU: 1, maxH: 1 },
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
});
