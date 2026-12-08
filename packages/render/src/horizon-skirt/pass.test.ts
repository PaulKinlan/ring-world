import type { OverviewData } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { OverviewSkirtPass } from './pass.ts';

function makeFullOverview(key: string, width: number, height: number): OverviewData {
  return {
    ringKey: key,
    width,
    height,
    rows: [0, height],
    albedo: new Uint8Array(width * height * 4),
    heights: new Float32Array(width * height),
  };
}

function makeMockGpu(opts?: { failTextureOnCall?: number; failSamplerOnCall?: number }) {
  const g = globalThis as {
    GPUShaderStage?: { VERTEX: number; FRAGMENT: number };
    GPUBufferUsage?: { UNIFORM: number; COPY_DST: number };
    GPUTextureUsage?: { TEXTURE_BINDING: number; COPY_DST: number };
  };
  const origStage = g.GPUShaderStage;
  const origBuf = g.GPUBufferUsage;
  const origTex = g.GPUTextureUsage;
  g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
  g.GPUBufferUsage = { UNIFORM: 1, COPY_DST: 2 };
  g.GPUTextureUsage = { TEXTURE_BINDING: 4, COPY_DST: 2 };

  let texCall = 0;
  let samplerCall = 0;
  const liveTextures = new Set<number>();
  const liveBuffers = new Set<number>();
  const destroyedTextures: number[] = [];
  const destroyedBuffers: number[] = [];

  const device = {
    limits: { maxTextureDimension2D: 8192 },
    queue: { writeTexture() {}, writeBuffer() {} },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({}),
    createBuffer: () => {
      const id = liveBuffers.size + destroyedBuffers.length + 1;
      liveBuffers.add(id);
      return {
        destroy() {
          if (liveBuffers.delete(id)) destroyedBuffers.push(id);
        },
      };
    },
    createSampler: () => {
      samplerCall++;
      if (opts?.failSamplerOnCall === samplerCall) {
        throw new Error(`mock OOM createSampler #${samplerCall}`);
      }
      return {};
    },
    createTexture: () => {
      texCall++;
      if (opts?.failTextureOnCall === texCall) {
        throw new Error(`mock OOM createTexture #${texCall}`);
      }
      const id = texCall;
      liveTextures.add(id);
      return {
        createView: () => ({ texId: id }),
        destroy() {
          if (liveTextures.delete(id)) destroyedTextures.push(id);
        },
      };
    },
    createBindGroup: () => ({}),
  } as unknown as GPUDevice;

  return {
    device,
    liveTextures,
    liveBuffers,
    destroyedTextures,
    destroyedBuffers,
    restore() {
      g.GPUShaderStage = origStage;
      g.GPUBufferUsage = origBuf;
      g.GPUTextureUsage = origTex;
    },
  };
}

describe('OverviewSkirtPass OOM & resize lifecycle (#847)', () => {
  it('destroys uniformBuffer on partial init() failure without leaving live allocations', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const gpu = makeMockGpu({ failSamplerOnCall: 1 });
    try {
      const pass = new OverviewSkirtPass();
      await expect(pass.init(gpu.device, spec)).rejects.toThrow(/createSampler #1/);
      expect(gpu.liveBuffers.size).toBe(0);
      expect(gpu.destroyedBuffers).toEqual([1]);
    } finally {
      gpu.restore();
    }
  });

  it('destroys partial albedo texture on resized uploadOverview OOM and preserves live state', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const key1 = ringKey(spec);
    const gpu = makeMockGpu({ failTextureOnCall: 4 });
    try {
      const pass = new OverviewSkirtPass();
      await pass.init(gpu.device, spec);

      // Initial 64x16 overview succeeds (textures #1 and #2).
      pass.uploadOverview(makeFullOverview(key1, 64, 16));
      expect(pass.ready).toBe(true);
      expect(gpu.liveTextures).toEqual(new Set([1, 2]));

      // Resized 128x32 overview creates albedo (#3) then throws OOM on heights (#4):
      // #3 must be destroyed cleanly while #1 and #2 stay alive (no stale destroyed views).
      expect(() => pass.uploadOverview(makeFullOverview(key1, 128, 32))).toThrow(
        /createTexture #4/,
      );
      expect(gpu.liveTextures).toEqual(new Set([1, 2]));
      expect(gpu.destroyedTextures).toEqual([3]);

      pass.destroy();
      expect(gpu.liveTextures.size).toBe(0);
      expect(gpu.liveBuffers.size).toBe(0);
    } finally {
      gpu.restore();
    }
  });
});
