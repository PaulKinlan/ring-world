// Lifecycle, TAA dynamic-resolution target/viewport sizing, and 2-frame deferred GPU retirement
// tests for CloudsPass (#1332).
import { emptyViewState, FRAME_UNIFORMS_BYTES, type FrameContext } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext, HifiFrameTargets } from '../frame/hifi-hooks.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { skyPresetById } from '../sky/presets.ts';
import { buildCloudNoiseBakeWgsl, CloudNoise } from './noise.ts';
import {
  CLOUD_COMPOSITE_F16_WGSL,
  CLOUD_COMPOSITE_WGSL,
  CLOUD_HDR_CAP,
  CLOUD_MARCH_F16_WGSL,
  CLOUD_MARCH_WGSL,
  CLOUD_REPROJECT_F16_WGSL,
  CLOUD_REPROJECT_SUBGROUP_F16_WGSL,
  CLOUD_REPROJECT_WGSL,
  CloudsPass,
} from './pass.ts';
import { CLOUD_SHADOW_COMPUTE_WGSL } from './shadowmap.ts';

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
  const computeDispatches: Array<[number, number, number]> = [];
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
      dispatchWorkgroups: (x: number, y = 1, z = 1) => {
        computeDispatches.push([x, y, z]);
      },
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

  const frameUniforms = makeBuf({
    label: 'frameUniforms',
    size: FRAME_UNIFORMS_BYTES,
    usage: 0,
  });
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
    computeDispatches,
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

  it('guards eager-select divisors, singular clip1.w/normalize, and maxIdx in cloud WGSL and closes noise bake passes via try/finally (#1542)', async () => {
    expect(CLOUD_MARCH_WGSL).toContain('dAcc / max(wAcc, 1e-4)');
    expect(CLOUD_MARCH_WGSL).toContain('if (abs(clip1.w) <= 1e-6)');
    expect(CLOUD_REPROJECT_WGSL).toContain('if (abs(clip1.w) <= 1e-6)');
    expect(CLOUD_REPROJECT_WGSL).toContain('inverseSqrt(max(dirLen2, 1e-12))');
    expect(CLOUD_REPROJECT_WGSL).not.toContain('normalize(clip1.xyz / clip1.w)');
    expect(CLOUD_REPROJECT_WGSL).toContain('max(vec2<i32>(qW - 1, qH - 1), vec2<i32>(0))');
    expect(CLOUD_COMPOSITE_WGSL).toContain('if (abs(in.clip1.w) <= 1e-6)');
    expect(CLOUD_COMPOSITE_WGSL).toContain('dz / max(denom, 1e-12)');
    expect(CLOUD_COMPOSITE_WGSL).toContain(
      'max(vec2<i32>(i32(cu.sizes.z) - 1, i32(cu.sizes.w) - 1), vec2<i32>(0))',
    );

    let shapeEnds = 0;
    let detailEnds = 0;
    const destroyedTex: string[] = [];
    const device = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createComputePipeline: () => ({}),
      createBuffer: () => ({ destroy() {} }),
      createSampler: () => ({}),
      createBindGroup: () => ({}),
      createTexture: (desc: GPUTextureDescriptor) => ({
        label: desc.label ?? '',
        createView: () => ({}),
        destroy() {
          destroyedTex.push(desc.label ?? '');
        },
      }),
      createCommandEncoder: () => ({
        beginComputePass: (desc?: GPUComputePassDescriptor) => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {
            if (desc?.label === 'clouds bake detail pass') {
              throw new Error('simulated detail bake failure');
            }
          },
          end() {
            if (desc?.label === 'clouds bake shape pass') shapeEnds++;
            if (desc?.label === 'clouds bake detail pass') detailEnds++;
          },
        }),
        finish: () => ({}),
      }),
      queue: {
        writeBuffer() {},
        submit() {},
      },
    } as unknown as GPUDevice;

    expect(() => new CloudNoise(device)).toThrow('simulated detail bake failure');
    expect(shapeEnds).toBe(1);
    expect(detailEnds).toBe(1);
    expect(destroyedTex).toEqual(expect.arrayContaining(['clouds shape 3d', 'clouds detail 3d']));
  });

  it('prunes below-horizon march and reproject workgroups while clearing shrunk ping-pong history bands', async () => {
    const gpu = makeMockGpu();
    const pass = new CloudsPass({ noise: { shapeSize: 4, detailSize: 4, weatherSize: 8 } });
    await pass.init(gpu.device, RING);

    // Level view (h = 50 m < baseM = 1500 m, pitch = 0 rad): horizon splits screen cleanly in half.
    const ctx = gpu.makeCtx({ width: 256, height: 144, shared: true, frameSeq: 1 });
    ctx.view.pitch = 0;
    pass.encode(ctx);
    // Initial frame at 64x36 quarter-res: march uses (16, 4) (full wgY = 9), reproj uses (8, 8) (full wgY = 5).
    const initialDispatches = gpu.computeDispatches.slice(-2);
    expect(initialDispatches[0]?.[0]).toBe(4);
    expect(initialDispatches[0]?.[1]).toBeLessThan(18);
    expect(initialDispatches[1]?.[0]).toBe(8);
    expect(initialDispatches[1]?.[1]).toBeLessThan(5);

    // Pitch straight up so horizon is below screen -> full qH = 36 rows (march wgY = 18, reproj wgY = 5) execute.
    gpu.computeDispatches.length = 0;
    const upCtx1 = gpu.makeCtx({ width: 256, height: 144, shared: true, frameSeq: 2 });
    upCtx1.view.pitch = 0.7;
    pass.encode(upCtx1);
    expect(gpu.computeDispatches.slice(-2).map((d) => d[1])).toEqual([18, 5]);

    const upCtx2 = gpu.makeCtx({ width: 256, height: 144, shared: true, frameSeq: 3 });
    upCtx2.view.pitch = 0.7;
    pass.encode(upCtx2);
    expect(gpu.computeDispatches.slice(-2).map((d) => d[1])).toEqual([18, 5]);

    // Pitch back down (pitch = 0): march drops immediately (< 18); both ping-pong buffers clear old bottom band over 2 frames, then reproj drops too.
    gpu.computeDispatches.length = 0;
    const down1 = gpu.makeCtx({ width: 256, height: 144, shared: true, frameSeq: 4 });
    down1.view.pitch = 0;
    pass.encode(down1);
    expect(gpu.computeDispatches.slice(-2).map((d) => d[1])).toEqual([12, 5]);

    gpu.computeDispatches.length = 0;
    const down2 = gpu.makeCtx({ width: 256, height: 144, shared: true, frameSeq: 5 });
    down2.view.pitch = 0;
    pass.encode(down2);
    expect(gpu.computeDispatches.slice(-2).map((d) => d[1])).toEqual([12, 5]);

    gpu.computeDispatches.length = 0;
    const down3 = gpu.makeCtx({ width: 256, height: 144, shared: true, frameSeq: 6 });
    down3.view.pitch = 0;
    pass.encode(down3);
    expect(gpu.computeDispatches.slice(-2).map((d) => d[1])).toEqual([12, 3]);

    // shadowOverlay disables horizon pruning cleanly.
    pass.shadowOverlay = true;
    gpu.computeDispatches.length = 0;
    const ovCtx = gpu.makeCtx({ width: 256, height: 144, shared: true, frameSeq: 7 });
    ovCtx.view.pitch = 0;
    pass.encode(ovCtx);
    expect(gpu.computeDispatches.slice(-2).map((d) => d[1])).toEqual([18, 5]);

    expect(CLOUD_MARCH_WGSL).toContain('@workgroup_size(16, 2, 1)');
    expect(CLOUD_MARCH_WGSL).toContain('if (abs(t - lastWeatherT) >= 300.0)');
    expect(CLOUD_MARCH_WGSL).toContain('cachedInvCovRange = 1.0 / covReach;');
    expect(CLOUD_MARCH_WGSL).toContain('if (activeSunDay > 1e-4)');
    expect(CLOUD_MARCH_WGSL).toContain('if (powderTermBaseH < cf16(0.999))');
    expect(CLOUD_REPROJECT_WGSL).toContain('return ReprojOut(c, rawD.w >= farKm);');
    expect(CLOUD_REPROJECT_WGSL).toContain(
      'let tileMask = select(0u, 1u, isCloudy) | select(0u, 2u, !res.pureSky);',
    );
    expect(CLOUD_COMPOSITE_WGSL).toContain('if (in.isMixed == 0u)');
    expect(CLOUD_COMPOSITE_WGSL).toContain('if (in.isMixed == 0u && rawLimit >= maxDistM - 0.05)');
    expect(CLOUD_COMPOSITE_WGSL).toContain('else if (rawLimit >= maxDistM - 0.05)');

    pass.destroy();
  });

  it('coalesces into readOnlyDepth sharedColorPass with read-only depth pipeline and falls back standalone on writable depth (#2080)', async () => {
    const gpu = makeMockGpu();
    const pipeByDesc = new WeakMap<GPURenderPipeline, string>();
    let seq = 0;
    gpu.device.createRenderPipelineAsync = (async (desc: GPURenderPipelineDescriptor) => {
      const p = { tag: `${desc.label ?? 'pipe'}#${++seq}` } as unknown as GPURenderPipeline;
      pipeByDesc.set(p, desc.label ?? '');
      return p;
    }) as typeof gpu.device.createRenderPipelineAsync;

    const boundPipes: string[] = [];
    const makeTrackedPass = (): GPURenderPassEncoder =>
      ({
        setViewport: () => {},
        setScissorRect: () => {},
        setPipeline: (p: GPURenderPipeline) => {
          boundPipes.push(pipeByDesc.get(p) ?? 'unknown');
        },
        setBindGroup: () => {},
        setVertexBuffer: () => {},
        draw: () => {},
        drawIndirect: () => {},
        end: () => {},
      }) as unknown as GPURenderPassEncoder;

    const pass = new CloudsPass({ noise: { shapeSize: 4, detailSize: 4, weatherSize: 8 } });
    await pass.init(gpu.device, RING);

    const baseCtx = gpu.makeCtx({ width: 256, height: 144, shared: false, frameSeq: 1 });
    // 1. Read-only depth sharedColorPass (e.g. AtmospherePass host) coalesces with 0 standalone passes.
    const roCtx: HifiFrameContext = {
      ...baseCtx,
      sharedColorPass: { encoder: makeTrackedPass(), hasDepth: true, hasReadOnlyDepth: true },
    };
    pass.encode(roCtx);
    expect(gpu.standaloneDescs).toHaveLength(0);
    expect(boundPipes).toEqual(['clouds composite (ro-depth)']);

    // 2. Depthless sharedColorPass still selects the depthless composite pipeline.
    boundPipes.length = 0;
    const depthlessCtx: HifiFrameContext = {
      ...baseCtx,
      frameSeq: 2,
      sharedColorPass: { encoder: makeTrackedPass(), hasDepth: false },
    };
    pass.encode(depthlessCtx);
    expect(gpu.standaloneDescs).toHaveLength(0);
    expect(boundPipes).toEqual(['clouds composite']);

    // 3. Writable depth sharedColorPass (hasDepth: true, hasReadOnlyDepth absent) opens standalone pass.
    boundPipes.length = 0;
    const writableCtx: HifiFrameContext = {
      ...baseCtx,
      frameSeq: 3,
      sharedColorPass: { encoder: makeTrackedPass(), hasDepth: true },
    };
    pass.encode(writableCtx);
    expect(gpu.standaloneDescs).toHaveLength(1);
    expect(boundPipes).toEqual([]);

    pass.destroy();
  });

  it('specializes clouds march & composite pipelines non-blockingly and drops stale async pipelines across destroy()', async () => {
    expect(CLOUD_MARCH_WGSL).toContain('override CLOUD_USE_SUN: bool = true;');
    expect(CLOUD_MARCH_WGSL).toContain('override CLOUD_USE_DETAIL: bool = true;');
    expect(CLOUD_MARCH_WGSL).toContain('override CLOUD_USE_FAR_DISSOLVE: bool = true;');
    expect(CLOUD_COMPOSITE_WGSL).toContain('override CLOUD_SHADOW_OVERLAY: bool = false;');

    const gpu = makeMockGpu();
    const computeDescs: GPUComputePipelineDescriptor[] = [];
    const renderDescs: GPURenderPipelineDescriptor[] = [];
    const deferredMarch: Array<{
      desc: GPUComputePipelineDescriptor;
      resolve: (p: GPUComputePipeline) => void;
    }> = [];
    let holdAfterInit = false;
    let seq = 0;

    gpu.device.createComputePipelineAsync = ((desc: GPUComputePipelineDescriptor) => {
      computeDescs.push(desc);
      if (holdAfterInit && desc.label?.includes('clouds march')) {
        return new Promise<GPUComputePipeline>((resolve) => {
          deferredMarch.push({ desc, resolve });
        });
      }
      return Promise.resolve({ tag: `cp#${++seq}` } as unknown as GPUComputePipeline);
    }) as typeof gpu.device.createComputePipelineAsync;

    gpu.device.createRenderPipelineAsync = (async (desc: GPURenderPipelineDescriptor) => {
      renderDescs.push(desc);
      return { tag: `rp#${++seq}` } as unknown as GPURenderPipeline;
    }) as typeof gpu.device.createRenderPipelineAsync;

    const boundCompute: GPUComputePipeline[] = [];
    const origMakeCtx = gpu.makeCtx;
    const makeTrackedCtx = (frameSeq: number, camHM = 1.7): HifiFrameContext => {
      const ctx = origMakeCtx({ width: 256, height: 144, shared: false, frameSeq });
      return {
        ...ctx,
        view: { ...ctx.view, h: camHM },
        origin: { ...ctx.origin, h: camHM },
        encoder: {
          ...ctx.encoder,
          beginComputePass: (d?: GPUComputePassDescriptor) => {
            const cp = ctx.encoder.beginComputePass(d);
            let sawFirstInPass = false;
            return {
              ...cp,
              setPipeline: (p: GPUComputePipeline) => {
                if (
                  d?.label === 'clouds march' ||
                  (d?.label === 'clouds compute' && !sawFirstInPass)
                ) {
                  boundCompute.push(p);
                  sawFirstInPass = true;
                }
                cp.setPipeline(p);
              },
            };
          },
        } as unknown as GPUCommandEncoder,
      };
    };

    const pass = new CloudsPass({ noise: { shapeSize: 4, detailSize: 4, weatherSize: 8 } });
    await pass.init(gpu.device, RING);
    // Default composite pipelines disable overlay branch via specialization constants.
    expect(renderDescs.every((d) => d.fragment?.constants?.CLOUD_SHADOW_OVERLAY === 0)).toBe(true);

    holdAfterInit = true;
    pass.sunDirOverride = [0.25, 0.12, -0.5];
    pass.detailEnabled = false;
    computeDescs.length = 0;

    // Frame 1 falls back cleanly while async specialization is pending; Frame 2 deduplicates the request.
    pass.encode(makeTrackedCtx(1));
    pass.encode(makeTrackedCtx(2));
    await Promise.resolve();
    expect(deferredMarch).toHaveLength(1);
    const specConsts = deferredMarch[0]?.desc.compute.constants;
    expect(specConsts?.CLOUD_USE_SUN).toBe(0);
    expect(specConsts?.CLOUD_USE_DETAIL).toBe(0);
    expect(specConsts?.CLOUD_USE_FAR_DISSOLVE).toBe(0);

    // Resolve deferred pipeline -> Frame 3 immediately switches to the specialized pipeline.
    const specializedPipe = { tag: 'spec-march' } as unknown as GPUComputePipeline;
    deferredMarch[0]?.resolve(specializedPipe);
    await Promise.resolve();
    await Promise.resolve();
    pass.encode(makeTrackedCtx(3));
    expect(boundCompute.at(-1)).toBe(specializedPipe);

    // Turning on shadowOverlay lazily builds the CLOUD_SHADOW_OVERLAY: 1 pipeline once.
    renderDescs.length = 0;
    pass.shadowOverlay = true;
    pass.encode(makeTrackedCtx(4));
    await Promise.resolve();
    await Promise.resolve();
    expect(renderDescs.some((d) => d.fragment?.constants?.CLOUD_SHADOW_OVERLAY === 1)).toBe(true);

    // Stale async completion across destroy() must not resurrect a cached specialized pipeline.
    pass.detailEnabled = true;
    pass.encode(makeTrackedCtx(5));
    await Promise.resolve();
    expect(deferredMarch).toHaveLength(2);
    pass.destroy();
    const stalePipe = { tag: 'stale-march' } as unknown as GPUComputePipeline;
    deferredMarch[1]?.resolve(stalePipe);
    await Promise.resolve();

    // Re-init starts clean and re-uses prebuilt default pipelines without binding stalePipe.
    holdAfterInit = false;
    boundCompute.length = 0;
    await pass.init(gpu.device, RING);
    pass.detailEnabled = false;
    pass.encode(makeTrackedCtx(6));
    expect(boundCompute[0]).not.toBe(stalePipe);
    pass.destroy();
  });

  it('supports shader-f16 fallback, power-free silver-lining & HDR cap, reducedMotion drift freeze, standalone viewport + nested try/finally, and waitForPendingPipelines()', async () => {
    expect(CLOUD_HDR_CAP).toBe(6.0);
    for (const [label, code] of [
      ['march-f32', CLOUD_MARCH_WGSL],
      ['march-f16', CLOUD_MARCH_F16_WGSL],
      ['comp-f32', CLOUD_COMPOSITE_WGSL],
      ['comp-f16', CLOUD_COMPOSITE_F16_WGSL],
    ] as const) {
      expect(code, `${label} must be power-free`).not.toMatch(/\bpow\s*\(/);
      expect(code, `${label} must be derivative-free`).not.toMatch(
        /\b(dpdx|dpdy|fwidth)(Fine|Coarse)?\s*\(/,
      );
      expect(code, `${label} must clamp HDR`).toContain(
        'fn clampCloudHdr(rgb: vec3<f32>) -> vec3<f32>',
      );
      expect(code, `${label} must strip NaN with Metal-3-safe ordered comparison`).toContain(
        'rgb >= vec3<f32>(0.0)',
      );
      const ssMatches = code.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      );
      for (const m of ssMatches) {
        expect(Number(m[1]), `${label} smoothstep(${m[1]}, ${m[2]})`).toBeLessThan(Number(m[2]));
      }
    }
    expect(CLOUD_MARCH_WGSL).not.toContain('enable f16;');
    expect(CLOUD_MARCH_F16_WGSL).toContain('enable f16;');
    expect(CLOUD_MARCH_WGSL).toContain('fn cloudSilverLining(');
    expect(CLOUD_MARCH_F16_WGSL).toContain('fn cloudSilverLining(');
    expect(CLOUD_COMPOSITE_WGSL).not.toContain('enable f16;');
    expect(CLOUD_COMPOSITE_F16_WGSL).toContain('enable f16;');
    // Bilateral weight accumulation stays strictly f32 to prevent f16 1/wSum +Inf/NaN on sharp depth edges.
    expect(CLOUD_COMPOSITE_F16_WGSL).toContain('var acc = vec4<f32>(0.0);');
    expect(CLOUD_COMPOSITE_F16_WGSL).toContain('result = acc / wSum;');
    expect(CLOUD_REPROJECT_WGSL).toContain('fn sanitizeCloudRgba(c: vec4<f32>) -> vec4<f32>');
    expect(CLOUD_REPROJECT_WGSL).toContain('c.rgb >= vec3<f32>(0.0)');

    // 1. Hardware shader-f16 detection + destroy() reset + standalone viewport & end()-throw view cleanup.
    const gpu = makeMockGpu();
    const shaderSources: string[] = [];
    const uniformSnapshots: Float32Array[] = [];
    let throwOnEnd = false;
    const origCreateShader = gpu.device.createShaderModule;
    gpu.device.createShaderModule = ((desc: GPUShaderModuleDescriptor) => {
      shaderSources.push(desc.code);
      return origCreateShader(desc);
    }) as typeof gpu.device.createShaderModule;
    gpu.device.queue.writeBuffer = ((
      buf: GPUBuffer,
      _offset: number,
      data: ArrayBufferView | ArrayBuffer,
      dataOffset = 0,
      size?: number,
    ) => {
      if ((buf as unknown as { label?: string }).label === 'clouds pass uniforms') {
        const ab = data instanceof ArrayBuffer ? data : data.buffer;
        const byteOffset = data instanceof ArrayBuffer ? dataOffset : data.byteOffset + dataOffset;
        const byteLen = size ?? (data instanceof ArrayBuffer ? data.byteLength : data.byteLength);
        uniformSnapshots.push(new Float32Array(ab.slice(byteOffset, byteOffset + byteLen)));
      }
    }) as typeof gpu.device.queue.writeBuffer;
    Object.defineProperty(gpu.device, 'features', {
      value: new Set<string>(['shader-f16']),
      configurable: true,
    });

    const pass = new CloudsPass({
      noise: { shapeSize: 4, detailSize: 4, weatherSize: 8 },
      reducedMotion: true,
    });
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.reducedMotion).toBe(true);
    await pass.init(gpu.device, RING);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(
      shaderSources.some((s) => s.includes('enable f16;') && s.includes('cloudSilverLining')),
    ).toBe(true);
    expect(
      shaderSources.some((s) => s.includes('enable f16;') && s.includes('CLOUD_SHADOW_OVERLAY')),
    ).toBe(true);

    // 2. Standalone render pass applies 5-arg applySharedColorViewport and freezes drift across +60 s under reducedMotion.
    const ctx1 = gpu.makeCtx({
      width: 256,
      height: 144,
      internalWidth: 128,
      internalHeight: 72,
      shared: false,
      frameSeq: 1,
    });
    ctx1.timeS = 43_200;
    pass.encode(ctx1);
    expect(gpu.viewports.at(-1)).toEqual([0, 0, 128, 72, 0, 1]);
    expect(pass.lastUploadedBytes).toBe(256);

    const ctx2 = gpu.makeCtx({
      width: 256,
      height: 144,
      internalWidth: 128,
      internalHeight: 72,
      shared: false,
      frameSeq: 2,
    });
    ctx2.timeS = 43_260;
    pass.encode(ctx2);
    // Exact 0-byte steady-state upload under reducedMotion proves all 64 uniform floats stayed frozen!
    expect(pass.lastUploadedBytes).toBe(0);
    expect(uniformSnapshots.length).toBe(1);
    const u1 = uniformSnapshots[0] as Float32Array;
    // Frozen historyFrames = 1 (48), frameSlot = 0 (51), jitter = 0 (54).
    expect(u1[48]).toBe(1);
    expect(u1[51]).toBe(0);
    expect(u1[54]).toBe(0);

    // Disabling reducedMotion resumes wind drift and temporal jitter cleanly.
    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);
    const ctx3 = gpu.makeCtx({
      width: 256,
      height: 144,
      internalWidth: 128,
      internalHeight: 72,
      shared: false,
      frameSeq: 3,
    });
    ctx3.timeS = 43_260;
    pass.encode(ctx3);
    expect(pass.lastUploadedBytes).toBe(256);
    const u3 = uniformSnapshots.at(-1) as Float32Array;
    expect(u3[32]).not.toBe(u1[32]);
    expect(u3[54]).toBe(1);

    // 3. Nested try/finally clears #colorAttachment.view even if standalone compPass.end() throws.
    const ctxThrowEnd = gpu.makeCtx({
      width: 256,
      height: 144,
      internalWidth: 128,
      internalHeight: 72,
      shared: false,
      frameSeq: 4,
    });
    const origBeginRp = ctxThrowEnd.encoder.beginRenderPass;
    ctxThrowEnd.encoder.beginRenderPass = (desc: GPURenderPassDescriptor) => {
      const rp = origBeginRp(desc);
      return {
        ...rp,
        end: () => {
          if (throwOnEnd) throw new Error('boom-end');
          rp.end();
        },
      };
    };
    throwOnEnd = true;
    expect(() => pass.encode(ctxThrowEnd)).toThrow('boom-end');
    const lastDesc = gpu.standaloneDescs.at(-1);
    const lastAtt = Array.isArray(lastDesc?.colorAttachments)
      ? lastDesc.colorAttachments[0]
      : undefined;
    expect(lastAtt?.view).toBeUndefined();
    throwOnEnd = false;

    // 4. pendingSpecializedPipelineCount + waitForPendingPipelines() track async compiles.
    let resolveSpec!: (p: GPUComputePipeline) => void;
    gpu.device.createComputePipelineAsync = (() =>
      new Promise<GPUComputePipeline>((resolve) => {
        resolveSpec = resolve;
      })) as typeof gpu.device.createComputePipelineAsync;
    pass.detailEnabled = false;
    pass.encode(gpu.makeCtx({ width: 256, height: 144, shared: false, frameSeq: 5 }));
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    const waiter = pass.waitForPendingPipelines();
    resolveSpec({ tag: 'spec-ok' } as unknown as GPUComputePipeline);
    await waiter;
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
  });

  it('runs without global WebGPU enum stubs, falls back cleanly from rejected shader-f16 pipelines to f32, sanitizes tintRGB, and performs 0 total writeBuffer uploads on steady-state reducedMotion frames', async () => {
    const gpu = makeMockGpu();
    // Pre-initialize shared ShadowResources (owned by src/shadows/) before unstubbing globals so
    // this test strictly verifies zero bare GPU* globals across all src/clouds/ modules.
    ShadowResources.for(gpu.device);
    vi.unstubAllGlobals();
    let totalWrites = 0;
    let lastPassUniforms: Float32Array | null = null;
    gpu.device.queue.writeBuffer = ((
      buf: GPUBuffer,
      _offset: number,
      data: ArrayBufferView | ArrayBuffer,
      dataOffset = 0,
      size?: number,
    ) => {
      totalWrites++;
      if ((buf as unknown as { label?: string }).label === 'clouds pass uniforms') {
        const ab = data instanceof ArrayBuffer ? data : data.buffer;
        const byteOffset = data instanceof ArrayBuffer ? dataOffset : data.byteOffset + dataOffset;
        const byteLen = size ?? (data instanceof ArrayBuffer ? data.byteLength : data.byteLength);
        lastPassUniforms = new Float32Array(ab.slice(byteOffset, byteOffset + byteLen));
      }
    }) as typeof gpu.device.queue.writeBuffer;
    Object.defineProperty(gpu.device, 'features', {
      value: new Set<string>(['shader-f16']),
      configurable: true,
    });
    gpu.device.createShaderModule = ((desc: GPUShaderModuleDescriptor) =>
      ({
        label: desc.label ?? '',
      }) as unknown as GPUShaderModule) as typeof gpu.device.createShaderModule;
    const origCreateCompute = gpu.device.createComputePipelineAsync;
    gpu.device.createComputePipelineAsync = ((desc: GPUComputePipelineDescriptor) => {
      const mod = desc.compute.module as unknown as { label?: string };
      if (mod.label?.includes('(f16)')) {
        return Promise.reject(new Error('simulated f16 compile error'));
      }
      return origCreateCompute(desc);
    }) as typeof gpu.device.createComputePipelineAsync;

    const poisonedRing = {
      ...RING,
      atmosphere: {
        ...RING.atmosphere,
        tintRGB: [Number.NaN, -5, Number.POSITIVE_INFINITY] as [number, number, number],
      },
    };
    const pass = new CloudsPass({
      noise: { shapeSize: 4, detailSize: 4, weatherSize: 8 },
      reducedMotion: true,
    });
    await pass.init(gpu.device, poisonedRing);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    // Frame 1 populates uniforms, weather, and shadow map.
    const ctx1 = gpu.makeCtx({ width: 128, height: 72, shared: false, frameSeq: 1 });
    ctx1.ring = poisonedRing;
    ctx1.timeS = 43_200;
    pass.encode(ctx1);
    expect(pass.lastUploadedBytes).toBe(256);
    expect(lastPassUniforms).not.toBeNull();
    // Sanitized tintRGB (indices 44..46): NaN -> 1, -5 -> 0, +Inf -> 1.
    expect(lastPassUniforms?.[44]).toBe(1);
    expect(lastPassUniforms?.[45]).toBe(0);
    expect(lastPassUniforms?.[46]).toBe(1);

    // Frame 2 clears history reset (u[49] 1 -> 0) and caches steady-state shadow read uniforms.
    const ctx2 = gpu.makeCtx({ width: 128, height: 72, shared: false, frameSeq: 2 });
    ctx2.ring = poisonedRing;
    ctx2.timeS = 43_200.016;
    pass.encode(ctx2);

    // Frame 3 is steady-state under reducedMotion: 0 total writeBuffer calls across pass + shadow + weather!
    const writesBeforeSteady = totalWrites;
    const ctx3 = gpu.makeCtx({ width: 128, height: 72, shared: false, frameSeq: 3 });
    ctx3.ring = poisonedRing;
    ctx3.timeS = 43_200.032;
    pass.encode(ctx3);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(totalWrites - writesBeforeSteady).toBe(0);

    pass.destroy();
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('hoists silver-lining lobe, bounds loop radiances <= 2048, and maintains IEEE binary16+FTZ parity in CLOUD_MARCH_F16_WGSL (#736)', () => {
    for (const code of [CLOUD_MARCH_WGSL, CLOUD_MARCH_F16_WGSL]) {
      expect(code).toContain(
        'let sunRadBaseH = cvec3(min(max(sunRadBase, vec3<f32>(0.0)), vec3<f32>(2048.0)));',
      );
      expect(code).toContain('let silverFwdH = cf16(silverFwd2 * silverFwd2 * 0.42);');
      expect(code).toContain('if (silverFwdH > cf16(0.0))');
      expect(code).toContain('var TH: cf16 = cf16(1.0);');
      expect(code).toContain('var LH = cvec3(cf16(0.0));');
      expect(code).toContain('cf16(-20.0)');
      expect(code).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    }

    // IEEE binary16 + FTZ parity check across multi-scattering exp2 steps & extreme 1e6 star radiance clamp.
    const f16 = (val: number): number => {
      if (!Number.isFinite(val)) return Number.isNaN(val) ? Number.NaN : Math.sign(val) * 65504;
      if (val === 0) return 0;
      const sign = val < 0 ? -1 : 1;
      const abs = Math.abs(val);
      if (abs >= 65520) return sign * Number.POSITIVE_INFINITY;
      if (abs < 2 ** -14) return 0;
      const exp = Math.floor(Math.log2(abs));
      const scale = 2 ** (10 - exp);
      return sign * (Math.round(abs * scale) / scale);
    };

    let maxErr = 0;
    for (const od of [0, 5, 25, 120, 360]) {
      for (const dens of [0.01, 0.25, 0.8]) {
        const sOd32 = -(0.04 * Math.LOG2E) * od;
        const lt32 = 2 ** sOd32;
        const ms32 =
          1.2 * lt32 +
          0.55 * 2 ** (sOd32 * 0.5) +
          0.28 * 2 ** (sOd32 * 0.25) +
          0.1 * 2 ** (sOd32 * 0.065);
        const seg32 = 2 ** (-dens * 0.04 * Math.LOG2E * 60);
        const w32 = 1 - seg32;
        const rad32 = 1.5 * ms32 * w32;

        const sOd16 = Math.max(f16(sOd32), f16(-20));
        const lt16 = f16(2 ** sOd16);
        const ms16 = f16(
          f16(f16(1.2) * lt16) +
            f16(f16(0.55) * f16(2 ** f16(sOd16 * f16(0.5)))) +
            f16(f16(0.28) * f16(2 ** f16(sOd16 * f16(0.25)))) +
            f16(f16(0.1) * f16(2 ** f16(sOd16 * f16(0.065)))),
        );
        const seg16 = f16(2 ** Math.max(f16(-dens * 0.04 * Math.LOG2E * 60), f16(-20)));
        const w16 = f16(1 - seg16);
        const rad16 = f16(f16(f16(1.5) * ms16) * w16);

        expect(Number.isFinite(rad16)).toBe(true);
        maxErr = Math.max(maxErr, Math.abs(rad32 - rad16));
      }
    }
    expect(maxErr).toBeLessThanOrEqual(6e-3);

    // Extreme 1e6 star radiance clamped <= 2048 stays strictly < 65504 in binary16.
    const clampedSunH = f16(Math.min(1e6, 2048));
    const maxLsH = f16(clampedSunH * f16(4.5) + f16(2112));
    expect(Number.isFinite(maxLsH)).toBe(true);
    expect(maxLsH).toBeLessThan(65504);
  });

  it('uses tier-1 r8unorm 3D volumes with graceful fallback, fuses march+reproj into one compute pass, and wires f16 reproject & hoisted march/shadow ALU (#5293)', async () => {
    // 1. r8unorm 3D bake shader & CloudNoise selection/fallback.
    const r8Bake = buildCloudNoiseBakeWgsl('r8unorm');
    expect(r8Bake).toContain('var outTex: texture_storage_3d<r8unorm, write>;');
    expect(buildCloudNoiseBakeWgsl('rgba8unorm')).toContain(
      'var outTex: texture_storage_3d<rgba8unorm, write>;',
    );

    const makeFormatDevice = (features: string[], rejectR8 = false) => {
      const createdFormats: Record<string, GPUTextureFormat> = {};
      const dev = {
        features: new Set<string>(features),
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createComputePipeline: () => ({}),
        createBuffer: () => ({ destroy() {} }),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        createTexture: (desc: GPUTextureDescriptor) => {
          if (rejectR8 && desc.format === 'r8unorm') {
            throw new Error('simulated r8unorm 3d storage rejection');
          }
          createdFormats[desc.label ?? ''] = desc.format;
          return {
            label: desc.label ?? '',
            format: desc.format,
            createView: () => ({}),
            destroy() {},
          };
        },
        createCommandEncoder: () => ({
          beginComputePass: () => ({
            setPipeline() {},
            setBindGroup() {},
            dispatchWorkgroups() {},
            end() {},
          }),
          finish: () => ({}),
        }),
        queue: { writeBuffer() {}, submit() {} },
      } as unknown as GPUDevice;
      return { dev, createdFormats };
    };

    const tier1 = makeFormatDevice(['texture-formats-tier1']);
    const nTier1 = new CloudNoise(tier1.dev, { shapeSize: 8, detailSize: 4, weatherSize: 8 });
    expect(nTier1.volumeFormat).toBe('r8unorm');
    expect(tier1.createdFormats['clouds shape 3d']).toBe('r8unorm');
    expect(tier1.createdFormats['clouds detail 3d']).toBe('r8unorm');
    nTier1.destroy();

    const tier1Fallback = makeFormatDevice(['texture-formats-tier1'], true);
    const nFb = new CloudNoise(tier1Fallback.dev, { shapeSize: 8, detailSize: 4, weatherSize: 8 });
    expect(nFb.volumeFormat).toBe('rgba8unorm');
    expect(tier1Fallback.createdFormats['clouds shape 3d']).toBe('rgba8unorm');
    expect(tier1Fallback.createdFormats['clouds detail 3d']).toBe('rgba8unorm');
    nFb.destroy();

    const baseline = makeFormatDevice([]);
    const nBase = new CloudNoise(baseline.dev, { shapeSize: 8, detailSize: 4, weatherSize: 8 });
    expect(nBase.volumeFormat).toBe('rgba8unorm');
    nBase.destroy();

    // 2. WGSL invariants: f16 reproject variants, rawD early-out before rawColorTex, guarded 2x2 edge taps,
    //    hoisted march curvature/UV slopes & factored lightScale, hoisted shadow weather invariants.
    expect(CLOUD_REPROJECT_WGSL).not.toContain('enable f16;');
    expect(CLOUD_REPROJECT_F16_WGSL).toContain('enable f16;');
    expect(CLOUD_REPROJECT_F16_WGSL).toContain('alias cvec4 = vec4<f16>;');
    expect(CLOUD_REPROJECT_SUBGROUP_F16_WGSL.startsWith('enable subgroups;\nenable f16;')).toBe(
      true,
    );
    for (const code of [CLOUD_REPROJECT_WGSL, CLOUD_REPROJECT_F16_WGSL]) {
      const depthIdx = code.indexOf('let rawD = textureLoad(rawDepthTex, coord, 0);');
      const colorIdx = code.indexOf('let rawC = sanitizeCloudRgbaH(textureLoad(rawColorTex');
      expect(depthIdx).toBeGreaterThan(0);
      expect(colorIdx).toBeGreaterThan(depthIdx);
      // The flight filter must use the current depth-validated cross, not blur history (#7164).
      expect(code).toContain('if (flightFilter == 0.0 && rawC.a');
      expect(code).toContain('current = mix(rawC, mean, cf16(flightFilter));');
      expect(code).toContain('let blended = mix(histC, current, alpha);');
      expect(code).toContain('if (v00) {');
      expect(code).toContain('if (v11) {');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)(Fine|Coarse)?\s*\(/);
    }
    expect(CLOUD_MARCH_F16_WGSL).toContain('let quadHeightCoeff = dir.x * dir.x * invTwoR;');
    expect(CLOUD_MARCH_F16_WGSL).toContain('let dirSUv = dir.xy * CLOUD_SHAPE_INV_PERIOD;');
    expect(CLOUD_MARCH_F16_WGSL).toContain('let lightScale = cu.layer.w * densityScale;');
    expect(CLOUD_MARCH_F16_WGSL).toContain('od = odRaw * lightScale;');
    expect(CLOUD_SHADOW_COMPUTE_WGSL).toContain('var cachedInvEffThick: f32 = 0.0;');
    expect(CLOUD_SHADOW_COMPUTE_WGSL).toContain('let baseSUvX = baseX * CLOUD_SHAPE_INV_PERIOD');

    // 3. Fused march+reproject single compute pass encoder + f16 reproject reporting.
    const gpu = makeMockGpu();
    Object.defineProperty(gpu.device, 'features', {
      value: new Set<string>(['shader-f16']),
      configurable: true,
    });
    const pass = new CloudsPass({ noise: { shapeSize: 4, detailSize: 4, weatherSize: 8 } });
    await pass.init(gpu.device, RING);
    expect(pass.usingF16).toBe(true);
    expect(pass.usingF16Reproj).toBe(true);

    const ctx = gpu.makeCtx({ width: 256, height: 144, shared: true, frameSeq: 1 });
    const passLabels: string[] = [];
    const opsOrder: string[] = [];
    const origBegin = ctx.encoder.beginComputePass;
    ctx.encoder.clearBuffer = (() => {
      opsOrder.push('clearBuffer');
    }) as typeof ctx.encoder.clearBuffer;
    ctx.encoder.beginComputePass = (desc?: GPUComputePassDescriptor) => {
      const lbl = desc?.label ?? '';
      passLabels.push(lbl);
      opsOrder.push(`begin:${lbl}`);
      return origBegin(desc);
    };
    pass.encode(ctx);
    // Steady-state clouds compute fuses march + reproject into 1 compute pass, with clearBuffer before it.
    expect(passLabels.filter((l) => l === 'clouds compute')).toHaveLength(1);
    expect(passLabels).not.toContain('clouds march');
    expect(passLabels).not.toContain('clouds reproject');
    const clearIdx = opsOrder.indexOf('clearBuffer');
    const computeIdx = opsOrder.indexOf('begin:clouds compute');
    expect(clearIdx).toBeGreaterThanOrEqual(0);
    expect(computeIdx).toBeGreaterThan(clearIdx);

    pass.destroy();
    expect(pass.usingF16Reproj).toBe(false);
  });
});
