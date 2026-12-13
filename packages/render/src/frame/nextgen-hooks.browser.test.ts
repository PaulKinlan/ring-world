// Real Metal 3 WebGPU integration test for Renderer opt-in next-gen plumbing (#5376, #5374):
// verifies Prepass -> HiZPyramid -> downstream pass + translucent reactiveView clear -> ResolvePass
// + PostPass rcasSharpness end-to-end with zero GPU validation errors and clean resize/destroy.
import { type FrameContext, PASS_ORDER, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { PostPass } from '../post/pass.ts';
import { ResolvePass } from '../resolve/pass.ts';
import { HIFI_FLAG } from './hifi-hooks.ts';
import {
  type HiZPyramidSnapshot,
  type NextGenFrameContext,
  nextGenOptionsFromFlags,
} from './nextgen-hooks.ts';
import { Renderer } from './renderer.ts';
import { SCENE_DEPTH_FORMAT } from './targets.ts';
import { captureFrame, FakeView } from './testing.ts';

async function hasWebGpu(): Promise<boolean> {
  return Boolean(await navigator.gpu?.requestAdapter());
}

async function waitFor(pred: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out waiting for Renderer');
    await new Promise((res) => setTimeout(res, 2));
  }
}

function makeDepthQuadPrepass(): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const wgsl = /* wgsl */ `
@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  var pos = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(0.0, -1.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(0.0,  1.0), vec2<f32>(-1.0, 1.0),
  );
  return vec4<f32>(pos[min(vid, 5u)], 0.5, 1.0);
}
`;
  return {
    name: 'prepass-quad-stub',
    order: PASS_ORDER.prepass,
    async init(device: GPUDevice) {
      const mod = device.createShaderModule({ label: 'nextgen-prepass-stub', code: wgsl });
      pipeline = await device.createRenderPipelineAsync({
        label: 'nextgen-prepass-stub',
        layout: device.createPipelineLayout({ bindGroupLayouts: [] }),
        vertex: { module: mod, entryPoint: 'vs' },
        primitive: { topology: 'triangle-list' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'always',
        },
      });
    },
    setRing() {},
    encode(ctx: FrameContext) {
      if (!pipeline) return;
      const rp = ctx.encoder.beginRenderPass({
        label: 'nextgen-prepass-stub',
        colorAttachments: [],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthLoadOp: 'load',
          depthStoreOp: 'store',
        },
      });
      rp.setViewport(0, 0, ctx.width, ctx.height, 0, 1);
      rp.setScissorRect(0, 0, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.draw(6);
      rp.end();
      (ctx as NextGenFrameContext).prepassRan = true;
    },
    destroy() {
      pipeline = null;
    },
  };
}

describe('Renderer opt-in NextGenFramePlumbing (WebGPU, #5376, #5374)', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it('wires Prepass -> HiZPyramid -> consumer, reactiveView -> ResolvePass, and rcasSharpness -> PostPass with zero GPU errors', async (t) => {
    if (!(await hasWebGpu())) return t.skip();

    const gpuErrors: string[] = [];
    const seenHiZ: Array<{ mip0W: number; mip0H: number; mipCount: number } | null> = [];
    let ctxHiZSeen: HiZPyramidSnapshot | undefined;
    let ctxReactiveSeen: GPUTextureView | undefined;
    let boundReactiveSeen: GPUTextureView | null = null;

    const resolvePass = new ResolvePass({ taa: true });
    const origSetReactive = resolvePass.setReactiveMaskView.bind(resolvePass);
    resolvePass.setReactiveMaskView = (v) => {
      boundReactiveSeen = v;
      origSetReactive(v);
    };
    const postPass = new PostPass();

    const hiZConsumer: RenderPass & { setHiZPyramid(s: HiZPyramidSnapshot | null): void } = {
      name: 'hiz-consumer-spy',
      order: PASS_ORDER.trees,
      async init() {},
      setRing() {},
      setHiZPyramid(s) {
        seenHiZ.push(s ? { mip0W: s.mip0Width, mip0H: s.mip0Height, mipCount: s.mipCount } : null);
      },
      encode(ctx) {
        const ng = ctx as NextGenFrameContext;
        ctxHiZSeen = ng.hizPyramid;
        ctxReactiveSeen = ng.reactiveView;
      },
      destroy() {},
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0, fovRad: 1.1 }, true);

    const renderer = new Renderer({
      size: { width: 256, height: 128 },
      readable: true,
      flags: new Set([HIFI_FLAG]),
      quality: 'high',
      hizOcclusion: true,
      reactiveMask: true,
      rcasSharpness: 0.6,
      view,
      input: null,
      passes: [
        { id: 'prepass-quad-stub', module: { default: makeDepthQuadPrepass } },
        { id: 'hiz-consumer-spy', module: { default: () => hiZConsumer } },
        { id: 'resolve', module: { default: () => resolvePass } },
        { id: 'post', module: { default: () => postPass } },
      ],
      onFatal: (reason) => gpuErrors.push(reason),
    });
    cleanups.push(() => renderer.destroy());

    await renderer.start();
    const device = renderer.device;
    expect(device).not.toBeNull();
    if (!device) return;
    device.pushErrorScope('validation');

    renderer.setRing(debugRing());
    await waitFor(() => renderer.stats.passes.includes('post'));

    expect(postPass.rcasSharpness).toBeCloseTo(0.6, 5);

    // Frame 1: Prepass writes depth=0.5 left / 0.0 right -> HiZ builds half-res mip0 128x64,
    // reactiveMask clears r8unorm view and binds to ResolvePass, PostPass uses rcasSharpness=0.6.
    await captureFrame(renderer);
    expect(ctxHiZSeen).toBeDefined();
    expect(seenHiZ.at(-1)).toEqual({ mip0W: 128, mip0H: 64, mipCount: 8 });
    expect(ctxReactiveSeen).toBeDefined();
    expect(boundReactiveSeen).toBe(ctxReactiveSeen);

    // Dynamic resize updates both HiZPyramid and reactiveView cleanly.
    renderer.resize(320, 160, 1);
    await captureFrame(renderer);
    expect(ctxHiZSeen).toBeDefined();
    expect(seenHiZ.at(-1)).toEqual({ mip0W: 160, mip0H: 80, mipCount: 8 });
    expect(renderer.nextGen.reactiveView).not.toBeNull();

    // Runtime disable cleans targets & resets ResolvePass/consumer/PostPass.
    renderer.setHiZOcclusion(false);
    renderer.setReactiveMask(false);
    renderer.setRcasSharpness(0);
    expect(seenHiZ.at(-1)).toBeNull();
    expect(boundReactiveSeen).toBeNull();
    expect(postPass.rcasSharpness).toBe(0);
    await captureFrame(renderer);
    expect(ctxHiZSeen).toBeUndefined();
    expect(ctxReactiveSeen).toBeUndefined();

    const validationErr = await device.popErrorScope();
    expect(validationErr).toBeNull();
    expect(gpuErrors).toEqual([]);
  }, 60_000);

  it('activates GroundCover 5-arg HiZ, TreeHiZ, and AtmoHifi froxelVolumetrics from nextGenOptionsFromFlags on WebGPU', async (t) => {
    if (!(await hasWebGpu())) return t.skip();

    const gpuErrors: string[] = [];
    const gcCalls: Array<{ hasView: boolean; w: number; h: number; mips: number; prev: boolean }> =
      [];
    let gcCullEnabled = false;
    let treePrevViewProj: boolean | undefined;
    let froxelActive = false;
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0, fovRad: 1.1 }, true);

    const flags = new Set([HIFI_FLAG, 'hiz-cull', 'taau-reactive', 'froxel-volumetrics']);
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
        gcCullEnabled = v;
      },
      setHiZPyramid(v, w = 0, h = 0, mips = 0, prev = false) {
        gcCalls.push({ hasView: v !== null, w, h, mips, prev });
      },
      encode() {},
      destroy() {},
    };
    const treeSpy: RenderPass & { setHiZPyramid(s: HiZPyramidSnapshot | null): void } = {
      name: 'trees',
      order: PASS_ORDER.trees,
      async init() {},
      setRing() {},
      setHiZPyramid(s) {
        if (s) treePrevViewProj = s.usePrevViewProj;
      },
      encode() {},
      destroy() {},
    };
    const atmoSpy: RenderPass & { setVolumetricsEnabled(v: boolean): void } = {
      name: 'atmosphere-hifi',
      order: PASS_ORDER.prepare,
      async init() {},
      setRing() {},
      setVolumetricsEnabled(v) {
        froxelActive = v;
      },
      encode() {},
      destroy() {},
    };

    const renderer = new Renderer({
      size: { width: 256, height: 128 },
      readable: true,
      flags,
      ...nextGenOptionsFromFlags(flags),
      quality: 'high',
      view,
      input: null,
      passes: [
        { id: 'atmosphere-hifi', module: { default: () => atmoSpy } },
        { id: 'prepass-quad-stub', module: { default: makeDepthQuadPrepass } },
        { id: 'trees', module: { default: () => treeSpy } },
        { id: 'groundcover', module: { default: () => gcSpy } },
      ],
      onFatal: (reason) => gpuErrors.push(reason),
    });
    cleanups.push(() => renderer.destroy());

    await renderer.start();
    const device = renderer.device;
    expect(device).not.toBeNull();
    if (!device) return;
    device.pushErrorScope('validation');

    renderer.setRing(debugRing());
    await waitFor(() => renderer.stats.passes.includes('groundcover'));
    await captureFrame(renderer);

    expect(froxelActive).toBe(true);
    expect(gcCullEnabled).toBe(true);
    expect(treePrevViewProj).toBe(true);
    expect(gcCalls.at(-1)).toEqual({ hasView: true, w: 128, h: 64, mips: 8, prev: true });

    const validationErr = await device.popErrorScope();
    expect(validationErr).toBeNull();
    expect(gpuErrors).toEqual([]);
  }, 60_000);
});
