import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { GroundCoverPass } from '../groundcover/pass.ts';
import { ImpostorAtlas } from './impostors.ts';
import { TreePass } from './pass.ts';

function stubGpuGlobals(): void {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
    MAP_READ: 1,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
  });
  vi.stubGlobal('GPUTextureUsage', {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    RENDER_ATTACHMENT: 16,
  });
  vi.stubGlobal('GPUMapMode', { READ: 1 });
}

function makeMockDevice(
  opts: { deferPipelines?: boolean; failRenderPipeline?: boolean; failMapAsync?: boolean } = {},
) {
  let nextBufId = 0;
  let nextTexId = 0;
  const destroyedBuffers: number[] = [];
  const destroyedTextures: number[] = [];
  const gates: Array<() => void> = [];

  const device = {
    limits: {
      maxTextureArrayLayers: 16,
      minUniformBufferOffsetAlignment: 256,
    },
    createBindGroupLayout: () => ({}),
    createShaderModule: () => ({}),
    createPipelineLayout: () => ({}),
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      copyBufferToBuffer: () => {},
      finish: () => ({}),
    }),
    createComputePipelineAsync: () =>
      opts.deferPipelines
        ? new Promise((res) => {
            gates.push(() => res({}));
          })
        : Promise.resolve({}),
    createRenderPipelineAsync: () => {
      if (opts.failRenderPipeline) return Promise.reject(new Error('pipeline failed'));
      return opts.deferPipelines
        ? new Promise((res) => {
            gates.push(() => res({}));
          })
        : Promise.resolve({});
    },
    createBuffer: () => {
      const id = ++nextBufId;
      return {
        id,
        mapAsync: () =>
          opts.failMapAsync ? Promise.reject(new Error('device lost')) : Promise.resolve(),
        getMappedRange: () => new Uint32Array([7]).buffer,
        unmap: () => {},
        destroy: () => {
          destroyedBuffers.push(id);
        },
      };
    },
    createTexture: () => {
      const id = ++nextTexId;
      return {
        id,
        createView: () => ({ id }),
        destroy: () => {
          destroyedTextures.push(id);
        },
      };
    },
    queue: {
      writeBuffer: () => {},
      writeTexture: () => {},
      submit: () => {},
    },
  } as unknown as GPUDevice;

  return {
    device,
    gates,
    get createdBuffers() {
      return nextBufId;
    },
    get createdTextures() {
      return nextTexId;
    },
    destroyedBuffers,
    destroyedTextures,
  };
}

describe('GroundCoverPass, TreePass, and ImpostorAtlas GPU lifecycle guards', () => {
  it('GroundCoverPass destroys previous GPU buffers on re-init and frees staging buffer when readClumpCount fails', async () => {
    stubGpuGlobals();
    try {
      const mock = makeMockDevice({ failMapAsync: true });
      const pass = new GroundCoverPass({ windStrength: Number.NaN });
      const ring = debugRing();

      await pass.init(mock.device, ring);
      const firstPassBufs = mock.createdBuffers;
      expect(firstPassBufs).toBeGreaterThanOrEqual(5);

      // Failed readClumpCount must destroy its staging buffer in finally.
      const beforeRead = mock.createdBuffers;
      await expect(pass.readClumpCount()).rejects.toThrow('device lost');
      const stagingId = mock.createdBuffers;
      expect(stagingId).toBe(beforeRead + 1);
      expect(mock.destroyedBuffers).toContain(stagingId);

      // Re-init must destroy every buffer owned by the first GroundCoverPass init.
      await pass.init(mock.device, ring);
      const destroyedAfterReinit = new Set(mock.destroyedBuffers);
      expect(destroyedAfterReinit.size).toBeGreaterThanOrEqual(6);

      pass.destroy();
      const destroyedAfterDestroy = new Set(mock.destroyedBuffers);
      expect(destroyedAfterDestroy.size).toBeGreaterThanOrEqual(11);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('TreePass destroys newly created ImpostorAtlas and skips allocating buffers when destroy() races async init()', async () => {
    stubGpuGlobals();
    try {
      const mock = makeMockDevice({ deferPipelines: true });
      const pass = new TreePass({ windStrength: Number.NaN, bakeViewsPerFrame: Number.NaN });
      const ring = debugRing();

      const pending = pass.init(mock.device, ring);
      // Let ImpostorAtlas.create suspend at its createRenderPipelineAsync call, then destroy().
      await Promise.resolve();
      pass.destroy();
      // Release the ImpostorAtlas pipeline gate so ImpostorAtlas.create finishes after destroy().
      for (const resolve of mock.gates.splice(0)) resolve();
      await pending;

      // ImpostorAtlas textures & uniform buffer must be destroyed immediately; no post-await
      // TreePass pool/cull/visible buffers should have been allocated.
      expect(mock.createdTextures).toBeGreaterThanOrEqual(3);
      expect(new Set(mock.destroyedTextures).size).toBe(mock.createdTextures);
      expect(new Set(mock.destroyedBuffers).size).toBe(mock.createdBuffers);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ImpostorAtlas.create destroys its uniformBuffer when pipeline creation fails', async () => {
    stubGpuGlobals();
    try {
      const mock = makeMockDevice({ failRenderPipeline: true });
      const paletteBuf = {} as GPUBuffer;
      await expect(ImpostorAtlas.create(mock.device, paletteBuf)).rejects.toThrow(
        'pipeline failed',
      );
      expect(mock.createdBuffers).toBe(1);
      expect(mock.destroyedBuffers).toEqual([1]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
