import { emptyViewState, type FrameContext } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { buildTerrainShaderWgsl, TerrainPass } from './pass.ts';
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
    createRenderPipelineAsync() {
      if (opts.rejectPipeline) {
        return Promise.reject(new Error('OOM on terrain pipeline'));
      }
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
    expect(wgsl).toContain('let rawSignedFw = max(fwidth(rawSignedH), 0.04);');
    expect(wgsl).toContain('let farContourBlend = smoothstep(1800.0, 3500.0, distM);');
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
});
