// Node unit tests for ModelPass lifecycle, M1.5 sharedColorPass coalescing, TAA dynamic
// resolution viewport/scissor sizing, 2-frame deferred instance-buffer retirement, concurrent
// init cancellation/cleanup, and solar-opposition WGSL NaN guards (#1435).
import {
  type DecodedModel,
  emptyViewState,
  MODEL_INSTANCE_FIELD,
  MODEL_INSTANCE_STRIDE,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { MODEL_SHADER_WGSL } from './model.wgsl.ts';
import { ModelPass } from './pass.ts';

// Minimal WebGPU usage bitmasks for Node (browser globals are absent in --project node).
const g = globalThis as Record<string, unknown>;
const savedBufferUsage = g.GPUBufferUsage;
const savedTextureUsage = g.GPUTextureUsage;
const savedShaderStage = g.GPUShaderStage;

function installGpuGlobals(): void {
  g.GPUBufferUsage = {
    MAP_READ: 0x0001,
    MAP_WRITE: 0x0002,
    COPY_SRC: 0x0004,
    COPY_DST: 0x0008,
    INDEX: 0x0010,
    VERTEX: 0x0020,
    UNIFORM: 0x0040,
    STORAGE: 0x0080,
    INDIRECT: 0x0100,
    QUERY_RESOLVE: 0x0200,
  };
  g.GPUTextureUsage = {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    STORAGE_BINDING: 0x08,
    RENDER_ATTACHMENT: 0x10,
  };
  g.GPUShaderStage = {
    VERTEX: 0x1,
    FRAGMENT: 0x2,
    COMPUTE: 0x4,
  };
}

afterEach(() => {
  if (savedBufferUsage === undefined) delete g.GPUBufferUsage;
  else g.GPUBufferUsage = savedBufferUsage;
  if (savedTextureUsage === undefined) delete g.GPUTextureUsage;
  else g.GPUTextureUsage = savedTextureUsage;
  if (savedShaderStage === undefined) delete g.GPUShaderStage;
  else g.GPUShaderStage = savedShaderStage;
});

function makeTinyModel(): DecodedModel {
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normalsOct: new Int16Array([0, 32767, 0, 32767, 0, 32767]),
    uvs: new Uint16Array([0, 0, 65535, 0, 0, 65535]),
    masks: new Uint8Array([0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0]),
    indices: new Uint16Array([0, 1, 2]),
    lods: [{ firstIndex: 0, indexCount: 3 }],
    boundsM: { min: [0, 0, 0], max: [1, 1, 1], radius: 1.5 },
  };
}

interface MockBuffer extends GPUBuffer {
  readonly label: string;
  destroyed: boolean;
}

function makeMockDevice(
  opts: {
    pipelineFactory?: (desc: GPURenderPipelineDescriptor) => Promise<GPURenderPipeline>;
  } = {},
) {
  const buffers: MockBuffer[] = [];
  const textures: { destroyed: boolean; label: string }[] = [];
  const device = {
    queue: {
      writeBuffer: () => {},
      writeTexture: () => {},
      submit: () => {},
    },
    createShaderModule: (d: GPUShaderModuleDescriptor) => ({ label: d.label ?? '' }),
    createBindGroupLayout: (d: GPUBindGroupLayoutDescriptor) => ({ label: d.label ?? '' }),
    createPipelineLayout: (d: GPUPipelineLayoutDescriptor) => ({ label: d.label ?? '' }),
    createBindGroup: (d: GPUBindGroupDescriptor) => ({ label: d.label ?? '' }),
    createSampler: (d?: GPUSamplerDescriptor) => ({ label: d?.label ?? '' }),
    createTexture: (d: GPUTextureDescriptor) => {
      const tex = {
        label: d.label ?? '',
        destroyed: false,
        createView: () => ({ label: `${d.label ?? ''}.view` }),
        destroy() {
          tex.destroyed = true;
        },
      };
      textures.push(tex);
      return tex;
    },
    createBuffer: (d: GPUBufferDescriptor) => {
      const buf = {
        label: d.label ?? '',
        size: d.size,
        destroyed: false,
        destroy() {
          buf.destroyed = true;
        },
      } as unknown as MockBuffer;
      buffers.push(buf);
      return buf;
    },
    createRenderPipelineAsync: (d: GPURenderPipelineDescriptor) =>
      opts.pipelineFactory
        ? opts.pipelineFactory(d)
        : Promise.resolve({ label: d.label ?? '' } as unknown as GPURenderPipeline),
  } as unknown as GPUDevice;
  return { device, buffers, textures };
}

function makeInstances(count: number): Float32Array {
  const F = MODEL_INSTANCE_FIELD;
  const arr = new Float32Array(count * MODEL_INSTANCE_STRIDE);
  for (let i = 0; i < count; i++) {
    const o = i * MODEL_INSTANCE_STRIDE;
    arr[o + F.x] = 10 + (i % 20);
    arr[o + F.y] = (i % 5) - 2;
    arr[o + F.z] = 0;
    arr[o + F.yaw] = 0;
    arr[o + F.scale] = 1;
    arr[o + F.modelIndex] = 0;
    arr[o + F.tintSeed] = 0.5;
    arr[o + F.fade] = 1;
  }
  return arr;
}

describe('ModelPass lifecycle, coalescing, deferred retirement, and WGSL guards (#1435)', () => {
  it('coalesces into sharedColorPass with internal-target TAA dynres viewport/scissor', async () => {
    installGpuGlobals();
    const { device } = makeMockDevice();
    const ring = debugRing(2 * Math.PI * 1e6);
    const model = makeTinyModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(device, ring);
    pass.setInstances(makeInstances(4), 4);

    const viewports: number[][] = [];
    const scissors: number[][] = [];
    let sharedDraws = 0;
    let standaloneBeginCalls = 0;
    const sharedEnc = {
      setViewport: (...args: number[]) => viewports.push(args),
      setScissorRect: (...args: number[]) => scissors.push(args),
      setPipeline: () => {},
      setBindGroup: () => {},
      setVertexBuffer: () => {},
      setIndexBuffer: () => {},
      drawIndexed: () => {
        sharedDraws++;
      },
    } as unknown as GPURenderPassEncoder;

    const encoder = {
      beginRenderPass: () => {
        standaloneBeginCalls++;
        throw new Error('must not open standalone pass when coalescing');
      },
    } as unknown as GPUCommandEncoder;

    const ctx = {
      device,
      encoder,
      colorView: { label: 'color' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
      view: { ...emptyViewState(), yaw: 0, pitch: 0, fovRad: 1.2 },
      origin: { absS: 0, u: 0, h: 2 },
      ring,
      timeS: 0,
      quality: 'high',
      width: 1920,
      height: 1080,
      frameSeq: 1,
      prepassRan: true,
      sharedColorPass: { encoder: sharedEnc, hasDepth: true },
      targets: { internalWidth: 960, internalHeight: 540 },
    } as unknown as HifiFrameContext;

    pass.encode(ctx);
    expect(standaloneBeginCalls).toBe(0);
    expect(sharedDraws).toBeGreaterThanOrEqual(1);
    expect(pass.stats.drawsLit).toBe(sharedDraws);
    expect(viewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 960, 540]]);
    pass.destroy();
  });

  it('closes standalone render pass and clears attachment views in finally on normal exit and throw', async () => {
    installGpuGlobals();
    const { device } = makeMockDevice();
    const ring = debugRing(2 * Math.PI * 1e6);
    const model = makeTinyModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(device, ring);
    pass.setInstances(makeInstances(2), 2);

    const capturedDescs: GPURenderPassDescriptor[] = [];
    let endCalls = 0;
    let shouldThrow = false;

    const makeCtx = (frameSeq: number) =>
      ({
        device,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDescs.push(desc);
            return {
              setPipeline: () => {},
              setBindGroup: () => {},
              setVertexBuffer: () => {},
              setIndexBuffer: () => {},
              drawIndexed: () => {
                if (shouldThrow) throw new Error('simulated draw throw');
              },
              end: () => {
                endCalls++;
              },
            };
          },
        } as unknown as GPUCommandEncoder,
        colorView: { label: `color-${frameSeq}` } as unknown as GPUTextureView,
        depthView: { label: `depth-${frameSeq}` } as unknown as GPUTextureView,
        frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
        view: { ...emptyViewState(), yaw: 0, pitch: 0, fovRad: 1.2 },
        origin: { absS: 0, u: 0, h: 2 },
        ring,
        timeS: 0,
        quality: 'high',
        width: 128,
        height: 72,
        frameSeq,
        prepassRan: false,
      }) as unknown as HifiFrameContext;

    // Normal exit clears views.
    pass.encode(makeCtx(1));
    expect(endCalls).toBe(1);
    const desc1 = capturedDescs[0] as GPURenderPassDescriptor;
    expect(Array.from(desc1.colorAttachments)[0]?.view).toBeUndefined();
    expect(desc1.depthStencilAttachment?.view).toBeUndefined();

    // Draw throw still calls pass.end() and clears attachment views.
    shouldThrow = true;
    expect(() => pass.encode(makeCtx(2))).toThrow('simulated draw throw');
    expect(endCalls).toBe(2);
    const desc2 = capturedDescs[1] as GPURenderPassDescriptor;
    expect(Array.from(desc2.colorAttachments)[0]?.view).toBeUndefined();
    expect(desc2.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
  });

  it('defers replaced instance-buffer destruction by 2 frames and drains on destroy()', async () => {
    installGpuGlobals();
    const { device, buffers } = makeMockDevice();
    const ring = debugRing(2 * Math.PI * 1e6);
    const model = makeTinyModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(device, ring);

    const frameUniforms = { label: 'frame' } as unknown as GPUBuffer;
    const step = (frameSeq: number) => {
      const ctx = {
        device,
        encoder: {
          beginRenderPass: () => ({
            setPipeline: () => {},
            setBindGroup: () => {},
            setVertexBuffer: () => {},
            setIndexBuffer: () => {},
            drawIndexed: () => {},
            end: () => {},
          }),
        } as unknown as GPUCommandEncoder,
        colorView: { label: 'c' } as unknown as GPUTextureView,
        depthView: { label: 'd' } as unknown as GPUTextureView,
        frameUniforms,
        view: { ...emptyViewState(), yaw: 0, pitch: 0, fovRad: 1.2 },
        origin: { absS: 0, u: 0, h: 2 },
        ring,
        timeS: 0,
        quality: 'high',
        width: 128,
        height: 72,
        frameSeq,
        prepassRan: false,
      } as unknown as HifiFrameContext;
      pass.encode(ctx);
    };

    // Frame 1: initial capacity (256 entries).
    pass.setInstances(makeInstances(8), 8);
    step(1);
    const instBuffers = () => buffers.filter((b) => b.label === 'models.instances');
    expect(instBuffers().length).toBe(1);
    const firstBuf = instBuffers()[0] as MockBuffer;
    expect(firstBuf.destroyed).toBe(false);

    // Frame 2: grow beyond 256 -> old buffer must NOT be destroyed immediately.
    pass.setInstances(makeInstances(300), 300);
    step(2);
    expect(instBuffers().length).toBe(2);
    const secondBuf = instBuffers()[1] as MockBuffer;
    expect(firstBuf.destroyed).toBe(false);
    expect(secondBuf.destroyed).toBe(false);

    // Frame 3 (N+1): old buffer shifts from #retireBufNow -> #retireBufPrev (still alive).
    step(3);
    expect(firstBuf.destroyed).toBe(false);

    // Frame 4 (N+2): old buffer is now safely destroyed.
    step(4);
    expect(firstBuf.destroyed).toBe(true);
    expect(secondBuf.destroyed).toBe(false);

    // Grow again on frame 5 and destroy() immediately -> pending retired buffer drains immediately.
    pass.setInstances(makeInstances(600), 600);
    step(5);
    expect(secondBuf.destroyed).toBe(false);
    pass.destroy();
    expect(secondBuf.destroyed).toBe(true);
  });

  it('cancels stale concurrent same-device init() and guards solar-opposition normalization in WGSL', async () => {
    installGpuGlobals();
    const ring = debugRing(2 * Math.PI * 1e6);
    const resolvers: Array<() => void> = [];
    let callCount = 0;
    const { device } = makeMockDevice({
      pipelineFactory: (d) =>
        new Promise((resolve) => {
          callCount++;
          // First 7 calls belong to init #1 (held back); next 7 belong to init #2 (resolve immediately).
          if (callCount <= 7) {
            resolvers.push(() => resolve({ label: d.label ?? '' } as unknown as GPURenderPipeline));
          } else {
            resolve({ label: d.label ?? '' } as unknown as GPURenderPipeline);
          }
        }),
    });

    const pass = new ModelPass({ getModel: () => makeTinyModel() });
    const p1 = pass.init(device, ring);
    const p2 = pass.init(device, ring);
    await p2;
    for (const r of resolvers) r();
    await p1;
    pass.destroy();

    // WGSL guards against zero-length normals, sun vectors, and solar-opposition L + V == 0.
    expect(MODEL_SHADER_WGSL).toContain('nLen2 > 1e-8');
    expect(MODEL_SHADER_WGSL).toContain('sunLen2 > 1e-8');
    expect(MODEL_SHADER_WGSL).toContain('hvLen2 > 1e-8');
  });
});
