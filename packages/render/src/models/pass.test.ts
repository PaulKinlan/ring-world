import {
  type DecodedModel,
  emptyViewState,
  type FrameContext,
  MODEL_INSTANCE_STRIDE,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { MODEL_MATERIAL_UNIFORM_BYTES } from './material/index.ts';
import { MODEL_MATERIAL_GROUP } from './model.wgsl.ts';
import { ModelPass } from './pass.ts';

// Minimal WebGPU numeric flags so ModelPass.init() runs cleanly under Node tests.
if (!('GPUBufferUsage' in globalThis)) {
  Object.assign(globalThis, {
    GPUBufferUsage: { VERTEX: 32, INDEX: 16, UNIFORM: 64, STORAGE: 128, COPY_DST: 8 },
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
    GPUTextureUsage: {
      TEXTURE_BINDING: 4,
      RENDER_ATTACHMENT: 16,
      COPY_DST: 2,
      COPY_SRC: 1,
    },
  });
}

function makeFakeModel(): DecodedModel {
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normalsOct: new Int16Array([0, 0, 0, 0, 0, 0]),
    uvs: new Uint16Array([0, 0, 65535, 0, 0, 65535]),
    masks: new Uint8Array([0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0]),
    indices: new Uint16Array([0, 1, 2]),
    lods: [{ firstIndex: 0, indexCount: 3 }],
    boundsM: { min: [0, 0, 0], max: [1, 1, 0], radius: 1 },
  };
}

interface FakeBuffer {
  label?: string;
  size: number;
  destroyed: boolean;
  destroy(): void;
}

function makeFakeDevice() {
  const buffers: FakeBuffer[] = [];
  const writes: { buffer: FakeBuffer; bytes: Uint8Array }[] = [];

  const device = {
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createSampler: () => ({}),
    createTexture: () => ({
      createView: () => ({}),
      destroy: () => {},
    }),
    createBindGroup: (desc: unknown) => ({ desc }),
    createBuffer: (desc: { label?: string; size: number }) => {
      const b: FakeBuffer = {
        label: desc.label,
        size: desc.size,
        destroyed: false,
        destroy() {
          b.destroyed = true;
        },
      };
      buffers.push(b);
      return b;
    },
    queue: {
      writeBuffer: (
        buffer: FakeBuffer,
        _offset: number,
        data: ArrayBufferLike | ArrayBufferView,
        dataOffset = 0,
        size?: number,
      ) => {
        const src = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset + dataOffset, size ?? data.byteLength)
          : new Uint8Array(data, dataOffset, size);
        writes.push({ buffer, bytes: new Uint8Array(src) });
      },
      writeTexture: () => {},
    },
  } as unknown as GPUDevice;

  return { device, buffers, writes };
}

function packInstances(count: number): Float32Array {
  const out = new Float32Array(count * MODEL_INSTANCE_STRIDE);
  for (let i = 0; i < count; i++) {
    out.set([10 + i * 0.01, 0, 0, 0, 1, 0, 0.5, 1], i * MODEL_INSTANCE_STRIDE);
  }
  return out;
}

function makeCtx(device: GPUDevice, frameSeq: number, opts: { throwInDraw?: boolean } = {}) {
  const seenDescs: GPURenderPassDescriptor[] = [];
  const boundGroups: number[] = [];
  let ended = 0;

  const encoder = {
    beginRenderPass(desc: GPURenderPassDescriptor) {
      seenDescs.push(desc);
      return {
        setBindGroup(index: number) {
          boundGroups.push(index);
        },
        setPipeline() {},
        setVertexBuffer() {},
        setIndexBuffer() {},
        drawIndexed() {
          if (opts.throwInDraw) throw new Error('simulated draw failure');
        },
        end() {
          ended++;
        },
      } as unknown as GPURenderPassEncoder;
    },
  } as unknown as GPUCommandEncoder;

  const view = emptyViewState();
  view.fovRad = 1.2;
  const ctx: HifiFrameContext = {
    device,
    encoder,
    colorView: { id: 'color' } as unknown as GPUTextureView,
    depthView: { id: 'depth' } as unknown as GPUTextureView,
    frameUniforms: {} as GPUBuffer,
    view,
    origin: { absS: 0, u: 0, h: 0 },
    ring: debugRing(),
    timeS: 0,
    quality: 'low',
    width: 640,
    height: 360,
    frameSeq,
  };

  return { ctx, seenDescs, boundGroups, getEnded: () => ended };
}

describe('ModelPass material & lifecycle hygiene (#1434)', () => {
  it('uploads colour-free material uniforms on init, setRing, and setMaterial (never per frame) and binds group 3', async () => {
    const { device, buffers, writes } = makeFakeDevice();
    const ring = debugRing();
    const pass = new ModelPass({ getModel: () => makeFakeModel() });
    await pass.init(device, ring);

    const matBuf = buffers.find((b) => b.label === 'models.material');
    expect(matBuf).toBeDefined();
    expect(matBuf?.size).toBe(MODEL_MATERIAL_UNIFORM_BYTES);
    const matWrites = () => writes.filter((w) => w.buffer === matBuf);
    expect(matWrites().length).toBe(1);

    pass.setInstances(packInstances(1), 1);
    const frame1 = makeCtx(device, 1);
    pass.encode(frame1.ctx as FrameContext);
    expect(frame1.boundGroups).toContain(MODEL_MATERIAL_GROUP);
    // Steady-state encode does not re-upload material uniforms.
    expect(matWrites().length).toBe(1);

    pass.setRing({ ...ring, condition: 'wrecked', seed: ring.seed + 1n });
    expect(matWrites().length).toBe(2);
    expect(matWrites()[1]?.bytes).not.toEqual(matWrites()[0]?.bytes);

    pass.setMaterial({ province: 'highland' });
    expect(matWrites().length).toBe(3);

    pass.destroy();
    expect(matBuf?.destroyed).toBe(true);
  });

  it('closes render pass and clears attachment view refs on both normal exit and throw', async () => {
    const { device } = makeFakeDevice();
    const pass = new ModelPass({ getModel: () => makeFakeModel() });
    await pass.init(device, debugRing());
    pass.setInstances(packInstances(1), 1);

    // Normal exit (lit depth-write path).
    const ok = makeCtx(device, 1);
    pass.encode(ok.ctx as FrameContext);
    expect(ok.getEnded()).toBe(1);
    const okDesc = ok.seenDescs[0];
    expect(okDesc).toBeDefined();
    expect(
      (Array.from(okDesc?.colorAttachments ?? [])[0] as GPURenderPassColorAttachment).view,
    ).toBeUndefined();
    expect(okDesc?.depthStencilAttachment?.view).toBeUndefined();

    // Throwing path (equal-depth path).
    const boom = makeCtx(device, 2, { throwInDraw: true });
    boom.ctx.prepassRan = true;
    expect(() => pass.encode(boom.ctx as FrameContext)).toThrow('simulated draw failure');
    expect(boom.getEnded()).toBe(1);
    const boomDesc = boom.seenDescs[0];
    expect(
      (Array.from(boomDesc?.colorAttachments ?? [])[0] as GPURenderPassColorAttachment).view,
    ).toBeUndefined();
    expect(boomDesc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });

  it('defers old instance-buffer destruction across 2 frames when capacity grows', async () => {
    const { device, buffers } = makeFakeDevice();
    const pass = new ModelPass({ getModel: () => makeFakeModel() });
    await pass.init(device, debugRing());

    // Frame 1: initial buffer (capacity 256).
    pass.setInstances(packInstances(1), 1);
    pass.encode(makeCtx(device, 1).ctx as FrameContext);
    const instBuffers = () => buffers.filter((b) => b.label === 'models.instances');
    expect(instBuffers().length).toBe(1);
    const firstBuf = instBuffers()[0] as FakeBuffer;
    expect(firstBuf.destroyed).toBe(false);

    // Frame 2: grow capacity to 512 — old buffer is retired, NOT immediately destroyed.
    pass.setInstances(packInstances(300), 300);
    pass.encode(makeCtx(device, 2).ctx as FrameContext);
    expect(instBuffers().length).toBe(2);
    expect(firstBuf.destroyed).toBe(false);

    // Frame 3: moves from retireNow -> retirePrev, still alive during frame 3.
    pass.encode(makeCtx(device, 3).ctx as FrameContext);
    expect(firstBuf.destroyed).toBe(false);

    // Frame 4: retired buffer is now destroyed.
    pass.encode(makeCtx(device, 4).ctx as FrameContext);
    expect(firstBuf.destroyed).toBe(true);

    pass.destroy();
    expect(instBuffers().every((b) => b.destroyed)).toBe(true);
  });
});
