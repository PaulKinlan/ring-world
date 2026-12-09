// Lifecycle, TAA dynamic-resolution target/viewport sizing, and 2-frame deferred GPU retirement
// tests for CloudsPass (#1332).
import { emptyViewState, type FrameContext } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext, HifiFrameTargets } from '../frame/hifi-hooks.ts';
import { skyPresetById } from '../sky/presets.ts';
import { CLOUD_COMPOSITE_WGSL, CLOUD_MARCH_WGSL, CloudsPass } from './pass.ts';

const RING = skyPresetById('tuned').spec;

interface TrackedResource {
  label: string;
  destroyed: boolean;
  destroy(): void;
}

function makeMockGpu() {
  const textures: TrackedResource[] = [];
  const buffers: TrackedResource[] = [];
  const viewports: Array<[number, number, number, number, number, number]> = [];
  const scissors: Array<[number, number, number, number]> = [];
  const standaloneDescs: GPURenderPassDescriptor[] = [];
  let throwOnDraw = false;
  let standaloneEnded = 0;

  const makeTex = (desc: GPUTextureDescriptor): GPUTexture => {
    const rec: TrackedResource = {
      label: desc.label ?? '',
      destroyed: false,
      destroy() {
        rec.destroyed = true;
      },
    };
    textures.push(rec);
    return {
      label: rec.label,
      destroy: () => rec.destroy(),
      createView: () => ({ label: `${rec.label}.view` }) as unknown as GPUTextureView,
    } as unknown as GPUTexture;
  };

  const makeBuf = (desc: GPUBufferDescriptor): GPUBuffer => {
    const rec: TrackedResource = {
      label: desc.label ?? '',
      destroyed: false,
      destroy() {
        rec.destroyed = true;
      },
    };
    buffers.push(rec);
    return {
      label: rec.label,
      size: desc.size,
      destroy: () => rec.destroy(),
    } as unknown as GPUBuffer;
  };

  const makeComputePass = (): GPUComputePassEncoder =>
    ({
      setPipeline: () => {},
      setBindGroup: () => {},
      dispatchWorkgroups: () => {},
      end: () => {},
    }) as unknown as GPUComputePassEncoder;

  const makeRenderPass = (isShared: boolean): GPURenderPassEncoder =>
    ({
      setViewport: (x: number, y: number, w: number, h: number, minD: number, maxD: number) => {
        viewports.push([x, y, w, h, minD, maxD]);
      },
      setScissorRect: (x: number, y: number, w: number, h: number) => {
        scissors.push([x, y, w, h]);
      },
      setPipeline: () => {},
      setBindGroup: () => {},
      setVertexBuffer: () => {},
      draw: () => {
        if (throwOnDraw) throw new Error('boom-draw');
      },
      drawIndirect: () => {
        if (throwOnDraw) throw new Error('boom-draw-indirect');
      },
      end: () => {
        if (!isShared) standaloneEnded++;
      },
    }) as unknown as GPURenderPassEncoder;

  const makeEncoder = (): GPUCommandEncoder =>
    ({
      beginComputePass: () => makeComputePass(),
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        standaloneDescs.push(desc);
        return makeRenderPass(false);
      },
      clearBuffer: () => {},
      finish: () => ({}) as unknown as GPUCommandBuffer,
    }) as unknown as GPUCommandEncoder;

  const device = {
    createBindGroupLayout: () => ({}) as unknown as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as unknown as GPUPipelineLayout,
    createShaderModule: () => ({}) as unknown as GPUShaderModule,
    createComputePipeline: () => ({}) as unknown as GPUComputePipeline,
    createComputePipelineAsync: async () => ({}) as unknown as GPUComputePipeline,
    createRenderPipeline: () => ({}) as unknown as GPURenderPipeline,
    createRenderPipelineAsync: async () => ({}) as unknown as GPURenderPipeline,
    createBindGroup: () => ({}) as unknown as GPUBindGroup,
    createSampler: () => ({}) as unknown as GPUSampler,
    createTexture: (desc: GPUTextureDescriptor) => makeTex(desc),
    createBuffer: (desc: GPUBufferDescriptor) => makeBuf(desc),
    createCommandEncoder: () => makeEncoder(),
    queue: {
      writeBuffer: () => {},
      writeTexture: () => {},
      submit: () => {},
    },
  } as unknown as GPUDevice;

  const frameUniforms = makeBuf({ label: 'frameUniforms', size: 528, usage: 0 });
  const colorView = { label: 'scene.color' } as unknown as GPUTextureView;
  const depthView = { label: 'scene.depth' } as unknown as GPUTextureView;

  const makeCtx = (opts: {
    width?: number;
    height?: number;
    internalWidth?: number;
    internalHeight?: number;
    shared?: boolean;
    frameSeq?: number;
  }): HifiFrameContext => {
    const w = opts.width ?? 256;
    const h = opts.height ?? 144;
    const targets: HifiFrameTargets | undefined =
      opts.internalWidth !== undefined && opts.internalHeight !== undefined
        ? ({
            internalWidth: opts.internalWidth,
            internalHeight: opts.internalHeight,
            outputWidth: w,
            outputHeight: h,
            views: {},
            textures: {},
            requestDepthCopy: () => {},
          } as unknown as HifiFrameTargets)
        : undefined;
    const base: FrameContext = {
      device,
      encoder: makeEncoder(),
      colorView,
      depthView,
      frameUniforms,
      ring: RING,
      view: { ...emptyViewState(), h: 50, pitch: 0.2, fovRad: Math.PI / 3 },
      origin: { absS: 0, u: 0, h: 50 },
      width: w,
      height: h,
      timeS: 43_200,
      quality: 'high',
      targets,
    };
    return {
      ...base,
      targets,
      frameSeq: opts.frameSeq,
      sharedColorPass: opts.shared ? { encoder: makeRenderPass(true), hasDepth: false } : undefined,
    };
  };

  return {
    device,
    textures,
    buffers,
    viewports,
    scissors,
    standaloneDescs,
    makeCtx,
    setThrowOnDraw(v: boolean) {
      throwOnDraw = v;
    },
    getStandaloneEnded() {
      return standaloneEnded;
    },
  };
}

describe('CloudsPass TAA dynres, deferred target retirement, and view cleanup (#1332)', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
      COPY_SRC: 4,
      INDIRECT: 256,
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

  it('clamps depthTex textureLoad coordinates against textureDimensions(depthTex) in march and composite WGSL', () => {
    expect(CLOUD_MARCH_WGSL).toContain(
      'let depthMax = max(vec2<i32>(textureDimensions(depthTex)) - vec2<i32>(1), vec2<i32>(0));',
    );
    expect(CLOUD_COMPOSITE_WGSL).toContain(
      'let depthMax = max(vec2<i32>(textureDimensions(depthTex)) - vec2<i32>(1), vec2<i32>(0));',
    );
  });

  it('sizes quarter-res targets and coalesced viewport/scissor from internalWidth/internalHeight under TAA dynres and defers target destruction by 2 frames', async () => {
    const gpu = makeMockGpu();
    const pass = new CloudsPass();
    await pass.init(gpu.device, RING);

    // Frame 1: 2x TAA dynres (128x72 internal vs 256x144 output) into coalesced sharedColorPass.
    pass.encode(
      gpu.makeCtx({
        width: 256,
        height: 144,
        internalWidth: 128,
        internalHeight: 72,
        shared: true,
        frameSeq: 1,
      }),
    );

    expect(pass.stats.quarterWidth).toBe(32);
    expect(pass.stats.quarterHeight).toBe(18);
    expect(gpu.viewports.at(-1)).toEqual([0, 0, 128, 72, 0, 1]);
    // Both active composite scissor and finally restore scissor stay within 128x72 internal target.
    expect(gpu.scissors.length).toBeGreaterThanOrEqual(2);
    for (const [, , sw, sh] of gpu.scissors) {
      expect(sw).toBeLessThanOrEqual(128);
      expect(sh).toBeLessThanOrEqual(72);
    }
    expect(gpu.scissors.at(-1)).toEqual([0, 0, 128, 72]);

    const firstWaveCloudTex = gpu.textures.filter(
      (t) => t.label.startsWith('clouds raw ') || t.label.startsWith('clouds history '),
    );
    const firstWaveTileBufs = gpu.buffers.filter((b) => b.label.startsWith('clouds tile '));
    expect(firstWaveCloudTex).toHaveLength(6);
    expect(firstWaveTileBufs).toHaveLength(2);
    expect(firstWaveCloudTex.every((t) => !t.destroyed)).toBe(true);
    expect(firstWaveTileBufs.every((b) => !b.destroyed)).toBe(true);

    // Frame 2: live TAA dynres step to 192x108 -> old targets must NOT be destroyed immediately.
    pass.encode(
      gpu.makeCtx({
        width: 256,
        height: 144,
        internalWidth: 192,
        internalHeight: 108,
        shared: true,
        frameSeq: 2,
      }),
    );
    expect(pass.stats.quarterWidth).toBe(48);
    expect(pass.stats.quarterHeight).toBe(27);
    expect(gpu.viewports.at(-1)).toEqual([0, 0, 192, 108, 0, 1]);
    expect(firstWaveCloudTex.every((t) => !t.destroyed)).toBe(true);
    expect(firstWaveTileBufs.every((b) => !b.destroyed)).toBe(true);

    // Frame 3: 1 frame later -> still alive in Prev queue.
    pass.encode(
      gpu.makeCtx({
        width: 256,
        height: 144,
        internalWidth: 192,
        internalHeight: 108,
        shared: true,
        frameSeq: 3,
      }),
    );
    expect(firstWaveCloudTex.every((t) => !t.destroyed)).toBe(true);
    expect(firstWaveTileBufs.every((b) => !b.destroyed)).toBe(true);

    // Frame 4: 2 frames after resize -> retired textures and buffers are destroyed cleanly.
    pass.encode(
      gpu.makeCtx({
        width: 256,
        height: 144,
        internalWidth: 192,
        internalHeight: 108,
        shared: true,
        frameSeq: 4,
      }),
    );
    expect(firstWaveCloudTex.every((t) => t.destroyed)).toBe(true);
    expect(firstWaveTileBufs.every((b) => b.destroyed)).toBe(true);

    // Resize again and verify destroy() drains queued retired targets immediately.
    const secondWaveCloudTex = gpu.textures.filter(
      (t) =>
        (t.label.startsWith('clouds raw ') || t.label.startsWith('clouds history ')) &&
        !firstWaveCloudTex.includes(t),
    );
    pass.encode(
      gpu.makeCtx({
        width: 256,
        height: 144,
        internalWidth: 128,
        internalHeight: 72,
        shared: true,
        frameSeq: 5,
      }),
    );
    expect(secondWaveCloudTex.every((t) => !t.destroyed)).toBe(true);
    pass.destroy();
    expect(secondWaveCloudTex.every((t) => t.destroyed)).toBe(true);
  });

  it('closes standalone composite render pass and clears #colorAttachment.view even on throw', async () => {
    const gpu = makeMockGpu();
    const pass = new CloudsPass();
    await pass.init(gpu.device, RING);

    gpu.setThrowOnDraw(true);
    expect(() =>
      pass.encode(
        gpu.makeCtx({
          width: 256,
          height: 144,
          internalWidth: 128,
          internalHeight: 72,
          shared: false,
          frameSeq: 1,
        }),
      ),
    ).toThrow('boom-draw');

    expect(gpu.getStandaloneEnded()).toBe(1);
    const desc = gpu.standaloneDescs[0];
    const att = Array.isArray(desc?.colorAttachments) ? desc.colorAttachments[0] : undefined;
    expect(att?.view).toBeUndefined();

    pass.destroy();
  });
});
