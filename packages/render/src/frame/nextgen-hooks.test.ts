// Pure-Node unit tests for Renderer opt-in next-gen Hi-Z, reactive-mask, and RCAS plumbing (#5376, #5374).
import { type FrameContext, PASS_ORDER, type RenderPass } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { HullFrameGate } from '../hull/policy.ts';
import { CameraPoseTracker } from './camera-motion.ts';
import {
  NEXTGEN_DEFAULT_RCAS_SHARPNESS,
  NEXTGEN_FROXEL_VOLUMETRICS_FLAG,
  NEXTGEN_HIZ_CULL_FLAG,
  NEXTGEN_TAAU_REACTIVE_FLAG,
  type NextGenFrameContext,
  NextGenFramePlumbing,
  nextGenOptionsFromFlags,
} from './nextgen-hooks.ts';
import { Renderer } from './renderer.ts';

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
    STORAGE_BINDING: 8,
    RENDER_ATTACHMENT: 16,
  });
  vi.stubGlobal('GPUMapMode', { READ: 1 });
}

function makePlumbingMockGpu() {
  let nextTexId = 0;
  const createdTextures: Array<{
    id: number;
    label: string;
    w: number;
    h: number;
    format: string;
  }> = [];
  const destroyedTextures: number[] = [];
  const renderPassLabels: string[] = [];
  const computePassLabels: string[] = [];

  const device = {
    features: new Set<string>(),
    limits: { maxTextureDimension2D: 4096, minUniformBufferOffsetAlignment: 256 },
    lost: new Promise<GPUDeviceLostInfo>(() => {}),
    addEventListener() {},
    removeEventListener() {},
    pushErrorScope() {},
    popErrorScope: () => Promise.resolve(null),
    createBindGroupLayout: () => ({}),
    createShaderModule: () => ({}),
    createPipelineLayout: () => ({}),
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipelineAsync: () => Promise.resolve({}),
    createRenderPipelineAsync: () => Promise.resolve({}),
    createBuffer: () => ({ destroy() {} }),
    createTexture: (desc: GPUTextureDescriptor) => {
      const id = ++nextTexId;
      const sz = desc.size as GPUExtent3DDict;
      createdTextures.push({
        id,
        label: desc.label ?? '',
        w: sz.width,
        h: sz.height ?? 1,
        format: desc.format,
      });
      return {
        id,
        width: sz.width,
        height: sz.height ?? 1,
        format: desc.format,
        createView: () => ({ id, label: `${desc.label ?? 'tex'}.view` }),
        destroy: () => destroyedTextures.push(id),
      };
    },
    createCommandEncoder: () => ({
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        renderPassLabels.push(desc.label ?? 'render');
        return {
          setPipeline() {},
          setBindGroup() {},
          setViewport() {},
          setScissorRect() {},
          draw() {},
          end() {},
        };
      },
      beginComputePass: (desc?: GPUComputePassDescriptor) => {
        computePassLabels.push(desc?.label ?? 'compute');
        return {
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        };
      },
      finish: () => ({}),
    }),
    queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
    destroy() {},
  } as unknown as GPUDevice;

  const gpu = {
    requestAdapter: () =>
      Promise.resolve({
        features: device.features,
        limits: device.limits,
        info: { vendor: 'test', architecture: 'test', device: 'test', description: 'test' },
        requestDevice: () => Promise.resolve(device),
      } as unknown as GPUAdapter),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  } as unknown as GPU;

  return { gpu, createdTextures, destroyedTextures, renderPassLabels, computePassLabels };
}

async function waitFor(pred: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out waiting for passes');
    await new Promise((res) => setTimeout(res, 2));
  }
}

describe('NextGenFramePlumbing in Renderer (#5376, #5374)', () => {
  it('allocates zero next-gen GPU resources and leaves PostPass rcasSharpness untouched when disabled', async () => {
    stubGpuGlobals();
    const mock = makePlumbingMockGpu();
    let seenHiz: unknown = 'unset';
    let seenReactive: unknown = 'unset';
    let rcasSetterCalls = 0;

    const prepassStub: RenderPass = {
      name: 'prepass',
      order: PASS_ORDER.prepass,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };
    const spyPass: RenderPass = {
      name: 'spy',
      order: PASS_ORDER.trees,
      async init() {},
      setRing() {},
      encode(ctx) {
        const ng = ctx as { hizPyramid?: unknown; reactiveView?: unknown };
        seenHiz = ng.hizPyramid;
        seenReactive = ng.reactiveView;
      },
      destroy() {},
    };
    const postSpy: RenderPass & { setRcasSharpness(v: number): void } = {
      name: 'post',
      order: PASS_ORDER.post,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setRcasSharpness() {
        rcasSetterCalls++;
      },
    };

    const r = new Renderer({
      size: { width: 320, height: 180 },
      flags: new Set(),
      quality: 'low',
      gpu: mock.gpu,
      passes: [
        { id: 'prepass', module: { default: () => prepassStub } },
        { id: 'spy', module: { default: () => spyPass } },
        { id: 'post', module: { default: () => postSpy } },
      ],
    });
    try {
      await r.start();
      r.setRing(debugRing());
      await waitFor(() => r.stats.passes.includes('post'));
      r.frame(16);

      expect(r.nextGen.hizOcclusion).toBe(false);
      expect(r.nextGen.reactiveMask).toBe(false);
      expect(r.nextGen.rcasSharpness).toBe(0);
      expect(seenHiz).toBeUndefined();
      expect(seenReactive).toBeUndefined();
      expect(rcasSetterCalls).toBe(0);
      expect(mock.createdTextures.some((t) => t.label.startsWith('nextgen.'))).toBe(false);
      expect(mock.renderPassLabels).not.toContain('nextgen.reactive-clear');
    } finally {
      r.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('wires HiZPyramid after Prepass, clears reactiveView into Resolve, forwards RCAS, and cleans up on destroy', async () => {
    stubGpuGlobals();
    const mock = makePlumbingMockGpu();

    const setHiZCalls: Array<{ mipCount: number; w: number; h: number } | null> = [];
    const setReactiveCalls: Array<GPUTextureView | null> = [];
    const setRcasValues: number[] = [];
    let ctxHizSeen = false;
    let ctxReactiveSeen = false;

    const prepassStub: RenderPass = {
      name: 'prepass',
      order: PASS_ORDER.prepass,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };
    const treeSpy: RenderPass & {
      setHiZPyramid(src: { mipCount: number; mip0Width: number; mip0Height: number } | null): void;
    } = {
      name: 'trees',
      order: PASS_ORDER.trees,
      async init() {},
      setRing() {},
      setHiZPyramid(src) {
        setHiZCalls.push(
          src ? { mipCount: src.mipCount, w: src.mip0Width, h: src.mip0Height } : null,
        );
      },
      encode(ctx) {
        const ng = ctx as { hizPyramid?: unknown; reactiveView?: unknown };
        ctxHizSeen = Boolean(ng.hizPyramid);
        ctxReactiveSeen = Boolean(ng.reactiveView);
      },
      destroy() {},
    };
    const resolveSpy: RenderPass & { setReactiveMaskView(v: GPUTextureView | null): void } = {
      name: 'resolve',
      order: PASS_ORDER.resolve,
      async init() {},
      setRing() {},
      setReactiveMaskView(v) {
        setReactiveCalls.push(v);
      },
      encode() {},
      destroy() {},
    };
    const postSpy: RenderPass & { setRcasSharpness(v: number): void } = {
      name: 'post',
      order: PASS_ORDER.post,
      async init() {},
      setRing() {},
      setRcasSharpness(v) {
        setRcasValues.push(v);
      },
      encode() {},
      destroy() {},
    };

    const gatedPost = { ...postSpy, outside: false, gate: new HullFrameGate() };
    const r = new Renderer({
      size: { width: 320, height: 180 },
      flags: new Set(),
      quality: 'high',
      hizOcclusion: true,
      reactiveMask: true,
      rcasSharpness: 1.4, // clamps to 1
      gpu: mock.gpu,
      passes: [
        { id: 'prepass', module: { default: () => prepassStub } },
        { id: 'trees', module: { default: () => treeSpy } },
        { id: 'resolve', module: { default: () => resolveSpy } },
        { id: 'post', module: { default: () => gatedPost } },
      ],
    });
    try {
      await r.start();
      r.setRing(debugRing());
      await waitFor(() => r.stats.passes.includes('post'));

      expect(setRcasValues).toEqual([1]);
      r.frame(16);

      expect(ctxHizSeen).toBe(true);
      expect(ctxReactiveSeen).toBe(true);
      expect(setHiZCalls).toHaveLength(1);
      expect(setHiZCalls[0]).toEqual({ mipCount: 8, w: 160, h: 90 });
      expect(setReactiveCalls).toHaveLength(1);
      expect(setReactiveCalls[0]).not.toBeNull();
      expect(mock.renderPassLabels).toContain('nextgen.reactive-clear');
      expect(
        mock.createdTextures.some(
          (t) => t.label === 'nextgen.reactive-mask' && t.format === 'r8unorm',
        ),
      ).toBe(true);

      // Resize updates reactive mask + Hi-Z dimensions cleanly.
      r.resize(400, 200, 1);
      r.frame(32);
      expect(setHiZCalls.at(-1)).toEqual({ mipCount: 8, w: 200, h: 100 });
      expect(r.nextGen.reactiveView).not.toBeNull();

      // Temporal history reset unbinds stale prev-frame Hi-Z ahead of preparePrepass(),
      // then re-binds the freshly built pyramid after PrepassPass.
      r.resetHistory();
      r.frame(48);
      expect(setHiZCalls.at(-2)).toBeNull();
      expect(setHiZCalls.at(-1)).toEqual({ mipCount: 8, w: 200, h: 100 });

      // Returning inside resets pass history through the hull gate, without a renderer reset.
      const beforeExit = setHiZCalls.length;
      gatedPost.outside = true;
      r.frame(64);
      gatedPost.outside = false;
      r.frame(80);
      expect(gatedPost.gate.transitions).toBe(2);
      expect(setHiZCalls.slice(beforeExit)).toEqual([null, { mipCount: 8, w: 200, h: 100 }]);

      // Runtime toggles disable & unbind cleanly.
      r.setRcasSharpness(0.35);
      expect(setRcasValues.at(-1)).toBeCloseTo(0.35, 6);
      r.setHiZOcclusion(false);
      r.setReactiveMask(false);
      expect(setHiZCalls.at(-1)).toBeNull();
      expect(setReactiveCalls.at(-1)).toBeNull();
    } finally {
      const nextGenIds = mock.createdTextures
        .filter((t) => t.label.startsWith('nextgen.'))
        .map((t) => t.id);
      r.destroy();
      for (const id of nextGenIds) {
        expect(mock.destroyedTextures).toContain(id);
      }
      vi.unstubAllGlobals();
    }
  });

  it('maps nextGenOptionsFromFlags and wires GroundCover 5-arg HiZ + AtmoHifi froxelVolumetrics + CloudShadow forwarding', async () => {
    expect(nextGenOptionsFromFlags(new Set())).toEqual({
      hizOcclusion: false,
      reactiveMask: false,
      froxelVolumetrics: false,
    });
    expect(nextGenOptionsFromFlags(new Set([NEXTGEN_HIZ_CULL_FLAG]))).toEqual({
      hizOcclusion: true,
      reactiveMask: false,
      froxelVolumetrics: false,
    });
    expect(nextGenOptionsFromFlags(new Set([NEXTGEN_TAAU_REACTIVE_FLAG]))).toEqual({
      hizOcclusion: false,
      reactiveMask: true,
      rcasSharpness: NEXTGEN_DEFAULT_RCAS_SHARPNESS,
      froxelVolumetrics: false,
    });
    expect(nextGenOptionsFromFlags(new Set([NEXTGEN_FROXEL_VOLUMETRICS_FLAG]))).toEqual({
      hizOcclusion: false,
      reactiveMask: false,
      froxelVolumetrics: true,
    });

    stubGpuGlobals();
    const mock = makePlumbingMockGpu();
    const gcCalls: Array<{
      view: GPUTextureView | null;
      w: number;
      h: number;
      mips: number;
      prev: boolean;
    }> = [];
    const gcEnabledLog: boolean[] = [];
    const treePrevFlags: Array<boolean | undefined> = [];
    const froxelToggles: boolean[] = [];
    let seenCloudView: GPUTextureView | undefined;
    let seenCloudMat: Float32Array | undefined;
    let seenCloudEnabled: boolean | undefined;

    const fakeCloudView = { label: 'clouds.shadow.view' } as unknown as GPUTextureView;
    const fakeCloudMat = new Float32Array(16);
    fakeCloudMat[0] = 2;

    const cloudsSpy: RenderPass & {
      prepareShadows(): void;
      readonly shadowMap: { view: GPUTextureView | null; matrix: Float32Array };
    } = {
      name: 'clouds',
      order: PASS_ORDER.clouds,
      shadowMap: { view: fakeCloudView, matrix: fakeCloudMat },
      async init() {},
      setRing() {},
      prepareShadows() {},
      encode() {},
      destroy() {},
    };
    const atmoSpy: RenderPass & { setVolumetricsEnabled(v: boolean): void } = {
      name: 'atmosphere-hifi',
      order: PASS_ORDER.prepare,
      async init() {},
      setRing() {},
      setVolumetricsEnabled(v) {
        froxelToggles.push(v);
      },
      encode(ctx) {
        const ng = ctx as NextGenFrameContext;
        seenCloudView = ng.cloudShadowView;
        seenCloudMat = ng.cloudShadowMatrix;
        seenCloudEnabled = ng.cloudShadowEnabled;
      },
      destroy() {},
    };
    const prepassStub: RenderPass = {
      name: 'prepass',
      order: PASS_ORDER.prepass,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };
    const treeSpy: RenderPass & {
      setHiZCullEnabled(v: boolean): void;
      setHiZPyramid(src: { usePrevViewProj?: boolean } | null): void;
    } = {
      name: 'trees',
      order: PASS_ORDER.trees,
      async init() {},
      setRing() {},
      setHiZCullEnabled() {},
      setHiZPyramid(src) {
        if (src) treePrevFlags.push(src.usePrevViewProj);
      },
      encode() {},
      destroy() {},
    };
    const gcSpy: RenderPass & {
      setHiZCullEnabled(v: boolean): void;
      setHiZPyramid(
        view: GPUTextureView | null,
        w?: number,
        h?: number,
        mips?: number,
        prev?: boolean,
      ): void;
    } = {
      name: 'groundcover',
      order: PASS_ORDER.groundcover,
      async init() {},
      setRing() {},
      setHiZCullEnabled(v) {
        gcEnabledLog.push(v);
      },
      setHiZPyramid(view, w = 0, h = 0, mips = 0, prev = false) {
        gcCalls.push({ view, w, h, mips, prev });
      },
      encode() {},
      destroy() {},
    };

    const r = new Renderer({
      size: { width: 320, height: 180 },
      flags: new Set([
        NEXTGEN_HIZ_CULL_FLAG,
        NEXTGEN_TAAU_REACTIVE_FLAG,
        NEXTGEN_FROXEL_VOLUMETRICS_FLAG,
      ]),
      ...nextGenOptionsFromFlags(
        new Set([
          NEXTGEN_HIZ_CULL_FLAG,
          NEXTGEN_TAAU_REACTIVE_FLAG,
          NEXTGEN_FROXEL_VOLUMETRICS_FLAG,
        ]),
      ),
      quality: 'high',
      gpu: mock.gpu,
      passes: [
        { id: 'atmosphere-hifi', module: { default: () => atmoSpy } },
        { id: 'prepass', module: { default: () => prepassStub } },
        { id: 'trees', module: { default: () => treeSpy } },
        { id: 'groundcover', module: { default: () => gcSpy } },
        { id: 'clouds', module: { default: () => cloudsSpy } },
      ],
    });
    try {
      await r.start();
      r.setRing(debugRing());
      await waitFor(() => r.stats.passes.includes('clouds'));

      expect(froxelToggles).toEqual([true]);
      r.frame(16);

      expect(seenCloudView).toBe(fakeCloudView);
      expect(seenCloudMat).toBe(fakeCloudMat);
      expect(seenCloudEnabled).toBe(true);
      expect(treePrevFlags).toEqual([true]);
      expect(gcEnabledLog).toEqual([true]);
      expect(gcCalls).toHaveLength(1);
      expect(gcCalls[0]).toMatchObject({ w: 160, h: 90, mips: 8, prev: true });
      expect(gcCalls[0]?.view).not.toBeNull();

      r.setHiZOcclusion(false);
      r.setFroxelVolumetrics(false);
      expect(gcEnabledLog.at(-1)).toBe(false);
      expect(gcCalls.at(-1)).toEqual({ view: null, w: 0, h: 0, mips: 0, prev: false });
      expect(froxelToggles.at(-1)).toBe(false);
    } finally {
      r.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('tracks camera motion with zero stationary churn and runs encodePostColorMotion once per frame (#6280)', () => {
    const tracker = new CameraPoseTracker();
    const ring = debugRing();
    const mkPoseCtx = (s: number, yaw = 0, extra = 0) =>
      ({
        ring,
        width: 1280,
        height: 720,
        view: { ts0: 0, s, u: 0, h: 100, yaw, pitch: 0, fovRad: 1.1 },
        targets: { internalWidth: 960, internalHeight: 540 },
        extra,
      }) as unknown as FrameContext;

    expect(tracker.shouldUpdateMotion(mkPoseCtx(100, 0, 0), 0)).toBe(true);
    expect(tracker.shouldUpdateMotion(mkPoseCtx(100, 0, 0), 0)).toBe(false);
    expect(tracker.shouldUpdateMotion(mkPoseCtx(101.5, 0, 0), 0)).toBe(true);
    expect(tracker.shouldUpdateMotion(mkPoseCtx(101.5, 0, 0), 0)).toBe(false);
    expect(tracker.shouldUpdateMotion(mkPoseCtx(101.5, 0.02, 0), 0)).toBe(true);
    expect(tracker.shouldUpdateMotion(mkPoseCtx(101.5, 0.02, 0), 0.1)).toBe(true);
    tracker.reset();
    expect(tracker.shouldUpdateMotion(mkPoseCtx(101.5, 0.02, 0), 0.1)).toBe(true);

    const plumbing = new NextGenFramePlumbing({ reactiveMask: false });
    const device = {} as GPUDevice;
    let motionCalls = 0;
    const motionPass: RenderPass & { encodeMotionReactive(c: FrameContext): void } = {
      name: 'craft',
      order: 330,
      async init() {},
      setRing() {},
      encode() {},
      encodeMotionReactive() {
        motionCalls++;
      },
      destroy() {},
    };
    const enc = {} as GPUCommandEncoder;
    const ctx = {
      targets: { views: { motion: {} as GPUTextureView } },
      reactiveView: undefined,
    } as unknown as NextGenFrameContext;

    plumbing.prepareFrame(device, enc, ctx, 640, 360, [motionPass]);
    plumbing.encodePostColorMotion(ctx, [motionPass]);
    plumbing.encodePostColorMotion(ctx, [motionPass]);
    expect(motionCalls).toBe(1);

    // Next frame with no motion or reactive target skips callbacks cleanly.
    const idleCtx = {
      targets: { views: {} },
      reactiveView: undefined,
    } as unknown as NextGenFrameContext;
    plumbing.prepareFrame(device, enc, idleCtx, 640, 360, [motionPass]);
    plumbing.encodePostColorMotion(idleCtx, [motionPass]);
    expect(motionCalls).toBe(1);

    // flushColor always flushes, but only writes deferred motion once the frame reaches resolve,
    // and always after the flush so the shared colour pass is closed first.
    const order: string[] = [];
    const coalescer = { flush: () => order.push('flush') } as unknown as Parameters<
      NextGenFramePlumbing['flushColor']
    >[0];
    const orderedPass = {
      ...motionPass,
      encodeMotionReactive() {
        order.push('motion');
      },
    };
    plumbing.prepareFrame(device, enc, ctx, 640, 360, [orderedPass]);
    plumbing.flushColor(coalescer, ctx, [orderedPass], PASS_ORDER.sceneCopy);
    expect(order).toEqual(['flush']);
    plumbing.flushColor(coalescer, ctx, [orderedPass], PASS_ORDER.resolve);
    plumbing.flushColor(coalescer, ctx, [orderedPass], PASS_ORDER.post);
    expect(order).toEqual(['flush', 'flush', 'motion', 'flush']);
    plumbing.teardown();
  });
});
