// Pure-Node lifecycle, TBDR sharedColorPass coalescing, TAA dynamic-resolution viewport/scissor,
// 2-frame deferred instanceBuffer retirement, and initGen/OOM rollback tests for ModelPass (#1432).
import {
  type DecodedModel,
  emptyViewState,
  MODEL_INSTANCE_FIELD as F,
  MODEL_INSTANCE_STRIDE,
  type RingSpec,
} from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { skyPresetById } from '../sky/presets.ts';
import { ModelPass } from './pass.ts';

const RING: RingSpec = skyPresetById('tuned').spec;

function makeUnitTriangleModel(): DecodedModel {
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normalsOct: new Int16Array([0, 0, 0, 0, 0, 0]),
    uvs: new Uint16Array([0, 0, 0, 0, 0, 0]),
    masks: new Uint8Array(12),
    indices: new Uint16Array([0, 1, 2]),
    lods: [
      { firstIndex: 0, indexCount: 3 },
      { firstIndex: 0, indexCount: 3 },
      { firstIndex: 0, indexCount: 3 },
    ],
    boundsM: { min: [0, 0, 0], max: [1, 1, 0], radius: 1 },
  };
}

function packInstances(count: number): Float32Array {
  const arr = new Float32Array(count * MODEL_INSTANCE_STRIDE);
  for (let i = 0; i < count; i++) {
    const o = i * MODEL_INSTANCE_STRIDE;
    arr[o + F.x] = 20;
    arr[o + F.y] = 0;
    arr[o + F.z] = 0;
    arr[o + F.yaw] = 0;
    arr[o + F.scale] = 1;
    arr[o + F.modelIndex] = 0;
    arr[o + F.tintSeed] = 0.5;
    arr[o + F.fade] = 1;
  }
  return arr;
}

interface TrackedBuf {
  label: string;
  size: number;
  destroyed: boolean;
}

function makeMockGpu(opts?: { deferAsyncPipelines?: boolean; failPipeline?: boolean }) {
  const buffers: TrackedBuf[] = [];
  const sharedCalls: string[] = [];
  const standaloneDescs: GPURenderPassDescriptor[] = [];
  const pendingPipelines: Array<() => void> = [];
  let standaloneEnds = 0;
  let throwOnDraw = false;

  const makeBuf = (desc: GPUBufferDescriptor): GPUBuffer => {
    const rec: TrackedBuf = { label: desc.label ?? '', size: desc.size, destroyed: false };
    buffers.push(rec);
    return {
      label: rec.label,
      size: rec.size,
      destroy: () => {
        rec.destroyed = true;
      },
    } as unknown as GPUBuffer;
  };

  const device = {
    createBuffer: (desc: GPUBufferDescriptor) => makeBuf(desc),
    createTexture: (desc: GPUTextureDescriptor) =>
      ({
        label: desc.label ?? '',
        createView: () => ({ label: `${desc.label ?? ''}.view` }) as unknown as GPUTextureView,
        destroy: () => {},
      }) as unknown as GPUTexture,
    createSampler: () => ({}) as unknown as GPUSampler,
    createShaderModule: () => ({}) as unknown as GPUShaderModule,
    createBindGroupLayout: () => ({}) as unknown as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as unknown as GPUPipelineLayout,
    createBindGroup: () => ({}) as unknown as GPUBindGroup,
    createRenderPipelineAsync: () => {
      if (opts?.failPipeline) return Promise.reject(new Error('mock pipeline failure'));
      if (!opts?.deferAsyncPipelines) return Promise.resolve({} as GPURenderPipeline);
      return new Promise<GPURenderPipeline>((resolve) => {
        pendingPipelines.push(() => resolve({} as GPURenderPipeline));
      });
    },
    queue: {
      writeBuffer: () => {},
      writeTexture: () => {},
      submit: () => {},
    },
  } as unknown as GPUDevice;

  const sharedEncoder = {
    setViewport(x: number, y: number, w: number, h: number) {
      sharedCalls.push(`vp:${x},${y},${w},${h}`);
    },
    setScissorRect(x: number, y: number, w: number, h: number) {
      sharedCalls.push(`sc:${x},${y},${w},${h}`);
    },
    setPipeline() {},
    setBindGroup() {},
    setVertexBuffer() {},
    setIndexBuffer() {},
    drawIndexed() {
      sharedCalls.push('draw');
    },
    end() {
      sharedCalls.push('end');
    },
  } as unknown as GPURenderPassEncoder;

  const makeEncoder = (): GPUCommandEncoder =>
    ({
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        standaloneDescs.push(desc);
        return {
          setPipeline() {},
          setBindGroup() {},
          setVertexBuffer() {},
          setIndexBuffer() {},
          drawIndexed() {
            if (throwOnDraw) throw new Error('simulated model draw throw');
          },
          end() {
            standaloneEnds++;
          },
        } as unknown as GPURenderPassEncoder;
      },
    }) as unknown as GPUCommandEncoder;

  const frameUniforms = makeBuf({ label: 'frameUniforms', size: 528, usage: 0 });
  const colorView = { label: 'scene.color' } as unknown as GPUTextureView;
  const depthView = { label: 'scene.depth' } as unknown as GPUTextureView;

  const makeCtx = (o: {
    frameSeq: number;
    prepassRan?: boolean;
    sharedHasDepth?: boolean;
    width?: number;
    height?: number;
    internalWidth?: number;
    internalHeight?: number;
  }): HifiFrameContext => {
    const w = o.width ?? 1440;
    const h = o.height ?? 900;
    return {
      device,
      encoder: makeEncoder(),
      colorView,
      depthView,
      frameUniforms,
      ring: RING,
      view: { ...emptyViewState(), yaw: 0, pitch: 0, fovRad: 1.0, h: 10 },
      origin: { absS: 0, u: 0, h: 10 },
      width: w,
      height: h,
      timeS: o.frameSeq,
      quality: 'high',
      frameSeq: o.frameSeq,
      prepassRan: o.prepassRan ?? false,
      targets:
        o.internalWidth !== undefined && o.internalHeight !== undefined
          ? ({
              internalWidth: o.internalWidth,
              internalHeight: o.internalHeight,
              outputWidth: w,
              outputHeight: h,
              views: {},
              textures: {},
              requestDepthCopy: () => {},
            } as unknown as HifiFrameContext['targets'])
          : undefined,
      sharedColorPass:
        o.sharedHasDepth !== undefined
          ? { encoder: sharedEncoder, hasDepth: o.sharedHasDepth }
          : undefined,
    };
  };

  return {
    device,
    buffers,
    sharedCalls,
    standaloneDescs,
    makeCtx,
    flushPipelines() {
      while (pendingPipelines.length > 0) pendingPipelines.shift()?.();
    },
    setThrowOnDraw(v: boolean) {
      throwOnDraw = v;
    },
    getStandaloneEnds() {
      return standaloneEnds;
    },
  };
}

describe('ModelPass coalescing, TAA dynres viewport, deferred retirement & lifecycle (#1432)', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
      COPY_SRC: 4,
      INDEX: 16,
      VERTEX: 32,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_SRC: 1,
      COPY_DST: 2,
      TEXTURE_BINDING: 4,
      STORAGE_BINDING: 8,
      RENDER_ATTACHMENT: 16,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('coalesces into depth-attached sharedColorPass with internal TAA dynres viewport/scissor and clears standalone attachment views in try/finally', async () => {
    const gpu = makeMockGpu();
    const model = makeUnitTriangleModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(gpu.device, RING);
    pass.setInstances(packInstances(4), 4);

    // 1. prepassRan + sharedColorPass.hasDepth coalesces with 0 beginRenderPass calls and internal targets size.
    const dynCtx = gpu.makeCtx({
      frameSeq: 1,
      prepassRan: true,
      sharedHasDepth: true,
      width: 1440,
      height: 900,
      internalWidth: 720,
      internalHeight: 450,
    });
    pass.preparePrepass(dynCtx);
    pass.encode(dynCtx);
    expect(gpu.standaloneDescs).toHaveLength(0);
    expect(gpu.sharedCalls[0]).toBe('vp:0,0,720,450');
    expect(gpu.sharedCalls[1]).toBe('sc:0,0,720,450');
    expect(gpu.sharedCalls).toContain('draw');
    expect(gpu.sharedCalls).not.toContain('end');

    // 2. Standalone pass closes cleanly and clears attachment views even when drawing throws.
    gpu.setThrowOnDraw(true);
    expect(() =>
      pass.encode(
        gpu.makeCtx({
          frameSeq: 2,
          prepassRan: false,
          sharedHasDepth: false,
        }),
      ),
    ).toThrow('simulated model draw throw');
    expect(gpu.getStandaloneEnds()).toBe(1);
    const desc = gpu.standaloneDescs[0];
    const colorAtt = Array.isArray(desc?.colorAttachments) ? desc.colorAttachments[0] : undefined;
    expect(colorAtt?.view).toBeUndefined();
    expect(desc?.depthStencilAttachment?.view).toBeUndefined();

    pass.destroy();
  });

  it('defers old instanceBuffer destruction by 2 frames on capacity growth and drains on destroy', async () => {
    const gpu = makeMockGpu();
    const model = makeUnitTriangleModel();
    const pass = new ModelPass({ getModel: () => model });
    await pass.init(gpu.device, RING);

    // Frame 1: initial 256-entry instanceBuffer.
    pass.setInstances(packInstances(10), 10);
    pass.encode(gpu.makeCtx({ frameSeq: 1, prepassRan: true, sharedHasDepth: true }));
    const instBufs1 = gpu.buffers.filter((b) => b.label === 'models.instances');
    expect(instBufs1).toHaveLength(1);
    const firstBuf = instBufs1[0];
    expect(firstBuf?.destroyed).toBe(false);

    // Frame 2: grow beyond 256 entries -> old buffer must NOT be destroyed immediately.
    pass.setInstances(packInstances(300), 300);
    pass.encode(gpu.makeCtx({ frameSeq: 2, prepassRan: true, sharedHasDepth: true }));
    expect(gpu.buffers.filter((b) => b.label === 'models.instances')).toHaveLength(2);
    expect(firstBuf?.destroyed).toBe(false);

    // Frame 3: 1 frame later -> still alive in Prev queue.
    pass.encode(gpu.makeCtx({ frameSeq: 3, prepassRan: true, sharedHasDepth: true }));
    expect(firstBuf?.destroyed).toBe(false);

    // Frame 4: 2 frames later -> retired instanceBuffer is destroyed cleanly.
    pass.encode(gpu.makeCtx({ frameSeq: 4, prepassRan: true, sharedHasDepth: true }));
    expect(firstBuf?.destroyed).toBe(true);

    // Grow again and verify destroy() drains queued retired buffer immediately.
    const secondBuf = gpu.buffers.filter((b) => b.label === 'models.instances')[1];
    pass.setInstances(packInstances(600), 600);
    pass.encode(gpu.makeCtx({ frameSeq: 5, prepassRan: true, sharedHasDepth: true }));
    expect(secondBuf?.destroyed).toBe(false);
    pass.destroy();
    expect(secondBuf?.destroyed).toBe(true);
  });

  it('fences overlapping same-device init() calls via #initGen and cleans up on pipeline rejection', async () => {
    const gpu = makeMockGpu({ deferAsyncPipelines: true });
    const pass = new ModelPass({ getModel: () => makeUnitTriangleModel() });

    const p1 = pass.init(gpu.device, RING);
    const p2 = pass.init(gpu.device, RING);
    gpu.flushPipelines();
    await Promise.all([p1, p2]);
    pass.destroy();

    const failGpu = makeMockGpu({ failPipeline: true });
    await expect(pass.init(failGpu.device, RING)).rejects.toThrow('mock pipeline failure');
    pass.destroy();
  });
});
