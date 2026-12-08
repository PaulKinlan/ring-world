import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { TerrainPass } from './pass.ts';

function makeMockDevice(opts: { deferPipelines?: boolean } = {}) {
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
    createRenderPipelineAsync() {
      if (!opts.deferPipelines) {
        return Promise.resolve({} as GPURenderPipeline);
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
});
