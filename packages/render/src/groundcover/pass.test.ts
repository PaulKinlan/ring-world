import { emptyViewState, type FrameContext } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { GroundCoverPass } from './pass.ts';
import type { GroundCoverTerrainSource } from './terrain-source.ts';

describe('GroundCoverPass non-finite timeS, view, and viewport guards (#977)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('guards non-finite timeS against poisoning wind uniforms and skips non-finite cam.h cleanly', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 32,
      INDEX: 16,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
      COPY_DST: 8,
      COPY_SRC: 4,
    });
    vi.stubGlobal('GPUTextureUsage', {
      TEXTURE_BINDING: 4,
      COPY_DST: 2,
    });

    const writtenParams: Float32Array[] = [];
    let computeDispatches = 0;
    let renderDraws = 0;
    const paramsBufTag = { destroy() {}, tag: 'params' };

    const device = {
      features: new Set<string>(),
      limits: { maxTextureArrayLayers: 64 },
      createBuffer(desc: GPUBufferDescriptor) {
        if (desc.label === 'groundcover params') return paramsBufTag;
        return { destroy() {} };
      },
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createSampler: () => ({}),
      createBindGroupLayout: () => ({}),
      createBindGroup: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipelineAsync: async () => ({}),
      createRenderPipelineAsync: async () => ({}),
      queue: {
        writeBuffer(buf: unknown, _offset: number, data: ArrayBufferLike | ArrayBufferView) {
          if (buf === paramsBufTag) {
            const bytes = ArrayBuffer.isView(data)
              ? new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
              : new Float32Array(data);
            writtenParams.push(new Float32Array(bytes));
          }
        },
        writeTexture() {},
      },
    } as unknown as GPUDevice;

    const fakeSource: GroundCoverTerrainSource = {
      ringKey: 'test',
      heightView: {} as GPUTextureView,
      slopeView: {} as GPUTextureView,
      materialView: {} as GPUTextureView,
      generation: 1,
      lookupSlot: () =>
        ({
          layer: 0,
          minH: -2,
          maxH: 20,
          centerH: 0,
          occupied: true,
        }) as unknown as ReturnType<GroundCoverTerrainSource['lookupSlot']>,
    };

    const ring = debugRing();
    const pass = new GroundCoverPass({ terrainSource: fakeSource });
    await pass.init(device, ring);

    const makeCtx = (overrides: Partial<FrameContext> = {}): FrameContext =>
      ({
        device,
        encoder: {
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {
              computeDispatches++;
            },
            end() {},
          }),
          beginRenderPass: () => ({
            setPipeline() {},
            setBindGroup() {},
            setVertexBuffer() {},
            setIndexBuffer() {},
            drawIndexedIndirect() {
              renderDraws++;
            },
            end() {},
          }),
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ...emptyViewState(), h: 2 },
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 10,
        quality: 'low',
        width: 640,
        height: 360,
        ...overrides,
      }) as FrameContext;

    // 1. Frame with non-finite cam.h skips compute and render passes cleanly.
    pass.encode(makeCtx({ view: { ...emptyViewState(), h: Number.NaN } }));
    expect(computeDispatches).toBe(0);
    expect(renderDraws).toBe(0);

    // 2. Valid frame followed by non-finite timeS + non-finite width/height uploads strictly finite wind uniforms.
    pass.encode(makeCtx({ timeS: 12.5 }));
    pass.encode(
      makeCtx({ timeS: Number.NaN, width: Number.NaN, height: Number.POSITIVE_INFINITY }),
    );
    pass.encode(makeCtx({ timeS: 13.0 }));
    expect(computeDispatches).toBe(3);
    expect(renderDraws).toBe(6); // 3 frames x (grass clumps + procedural rocks)
    expect(writtenParams).toHaveLength(3);
    for (const buf of writtenParams) {
      // Check worldParams (12..15), wind (316..319), prevWind (320..323), windOrigin (324..327).
      for (const idx of [12, 13, 14, 15, 316, 317, 318, 319, 320, 321, 322, 323, 324, 325]) {
        expect(Number.isFinite(buf[idx]), `params[${idx}] must be finite`).toBe(true);
      }
    }

    pass.destroy();
  });
});
