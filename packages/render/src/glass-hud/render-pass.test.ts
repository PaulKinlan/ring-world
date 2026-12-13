// Node unit tests for `GlassHudRenderPass` adapter and `Renderer` post-tonemap overlay handoff
// (Slice 2B-Render, `#5378`, Design 66).
import { emptyViewState, type FrameContext, PASS_ORDER, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { PASS_METADATA } from '../frame/passes-lazy.ts';
import { Renderer } from '../frame/renderer.ts';
import glassHudPassFactory, { GLASS_HUD_FLAG, flag as glassHudPassFlag } from './pass.ts';
import {
  createGlassHudRenderPass,
  GLASS_HUD_PASS_NAME,
  GLASS_HUD_PASS_ORDER,
  type GlassHudPassHandle,
  GlassHudRenderPass,
  isGlassHudRenderPass,
} from './render-pass.ts';

function makeFakeGpu(events: string[]): GPU {
  const device = {
    features: new Set<string>(),
    limits: { maxTextureDimension2D: 4096 },
    lost: new Promise<GPUDeviceLostInfo>(() => {}),
    queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
    addEventListener() {},
    removeEventListener() {},
    pushErrorScope() {},
    popErrorScope: () => Promise.resolve(null),
    createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
    createTexture: (desc: GPUTextureDescriptor) => {
      const sz = desc.size as GPUExtent3DDict;
      return {
        width: sz.width,
        height: sz.height ?? 1,
        format: desc.format,
        createView: () => ({ label: desc.label ?? 'tex-view' }) as unknown as GPUTextureView,
        destroy() {},
      } as unknown as GPUTexture;
    },
    createCommandEncoder: () =>
      ({
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          events.push(`renderPass:${String(desc.label ?? 'tonemap')}`);
          return {
            setPipeline() {},
            setBindGroup() {},
            setViewport() {},
            setScissorRect() {},
            draw() {},
            end() {},
          };
        },
        finish: () => ({}),
      }) as unknown as GPUCommandEncoder,
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createBindGroup: () => ({}) as GPUBindGroup,
    createShaderModule: () => ({}) as GPUShaderModule,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createRenderPipeline: () => ({}) as GPURenderPipeline,
    createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
    createSampler: () => ({}) as GPUSampler,
    destroy() {},
  } as unknown as GPUDevice;

  return {
    requestAdapter: () =>
      Promise.resolve({
        features: device.features,
        limits: device.limits,
        info: { vendor: 'test', architecture: 'test', device: 'test', description: 'test' },
        requestDevice: () => Promise.resolve(device),
      } as unknown as GPUAdapter),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  } as unknown as GPU;
}

async function waitFor(pred: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for passes');
    await new Promise((r) => setTimeout(r, 2));
  }
}

describe('GlassHudRenderPass adapter & Renderer handoff (Design 66, #5378)', () => {
  const renderers: Renderer[] = [];
  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('exposes bridge contract, post-tonemap order, and zero-cost idle/viewport skips', async () => {
    expect(GLASS_HUD_PASS_NAME).toBe('glass-hud');
    expect(GLASS_HUD_PASS_ORDER).toBe(870);
    expect(GLASS_HUD_PASS_ORDER).toBeGreaterThan(PASS_ORDER.post);
    expect(GLASS_HUD_PASS_ORDER).toBeLessThan(PASS_ORDER.debug);

    const pass: GlassHudPassHandle = createGlassHudRenderPass();
    expect(pass).toBeInstanceOf(GlassHudRenderPass);
    expect(isGlassHudRenderPass(pass)).toBe(true);
    expect(isGlassHudRenderPass(undefined)).toBe(false);
    expect(pass.device).toBeNull();

    const events: string[] = [];
    const gpu = makeFakeGpu(events);
    const adapter = await gpu.requestAdapter();
    if (!adapter) throw new Error('missing adapter');
    const device = await adapter.requestDevice();
    await pass.init(device, debugRing());
    expect(pass.device).toBe(device);

    const fakeEncoder = { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder;
    const baseCtx: FrameContext = {
      device,
      encoder: fakeEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 12 },
      ring: debugRing(),
      timeS: 0,
      quality: 'low',
      width: 640,
      height: 360,
    };

    // Empty panels skip without touching encoder
    pass.encode(baseCtx);
    expect(pass.stats.skipReason).toBe('empty');
    expect(pass.stats.drawCalls).toBe(0);

    // Inactive skips without touching encoder even when panels are set
    const fakePanelTex = {
      width: 100,
      height: 40,
      format: 'rgba8unorm',
      createView: () => ({}) as GPUTextureView,
    } as unknown as GPUTexture;
    pass.setPanels([
      { id: 'hud', rectPx: { x: 8, y: 8, width: 100, height: 40 }, texture: fakePanelTex },
    ]);
    pass.setActive(false);
    pass.encode(baseCtx);
    expect(pass.stats.skipReason).toBe('inactive');

    // Zero viewport skips safely
    pass.setActive(true);
    pass.encode({ ...baseCtx, width: 0, height: 360 });
    expect(pass.stats.skipReason).toBe('zero-viewport');

    pass.destroy();
    expect(pass.device).toBeNull();
  });

  it('delivers outputView, outputFormat, and non-aliasing sceneBackdropView after fallback ToneMap and clears before debug', async () => {
    const events: string[] = [];
    const observedOverlay: Array<{
      hasOutputView: boolean;
      hasOutputTex: boolean;
      outputFormat: GPUTextureFormat | undefined;
      hasBackdrop: boolean;
      aliasesOutput: boolean;
    }> = [];
    let debugHadOutputView = true;

    const glassOverlayPass: RenderPass = {
      name: 'glass-hud',
      order: GLASS_HUD_PASS_ORDER,
      async init() {},
      setRing() {},
      encode(ctx) {
        const h = ctx as HifiFrameContext & { sceneBackdropView?: GPUTextureView };
        observedOverlay.push({
          hasOutputView: Boolean(h.outputView),
          hasOutputTex: Boolean(h.outputTexture),
          outputFormat: h.outputFormat,
          hasBackdrop: Boolean(h.sceneBackdropView),
          aliasesOutput: h.sceneBackdropView === h.outputView,
        });
        events.push('encode:glass-hud');
      },
      destroy() {},
    };
    const debugSpy: RenderPass = {
      name: 'debug',
      order: PASS_ORDER.debug,
      async init() {},
      setRing() {},
      encode(ctx) {
        const h = ctx as HifiFrameContext;
        debugHadOutputView = Boolean(h.outputView);
        events.push('encode:debug');
      },
      destroy() {},
    };

    const r = new Renderer({
      size: { width: 320, height: 180 },
      flags: new Set(),
      quality: 'low',
      gpu: makeFakeGpu(events),
      passes: [
        { id: 'glass-hud', module: { default: () => glassOverlayPass } },
        { id: 'debug', module: { default: () => debugSpy } },
      ],
    });
    renderers.push(r);
    r.addPostToneMapHook(() => {
      events.push('hook:postToneMap');
    });
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.includes('glass-hud'));

    events.length = 0;
    r.frame(100);

    // Fallback ToneMap -> GlassHudRenderPass (`870`) -> PostToneMapHook -> Debug (`900`).
    const toneIdx = events.indexOf('renderPass:tonemap');
    const glassIdx = events.indexOf('encode:glass-hud');
    const hookIdx = events.indexOf('hook:postToneMap');
    const debugIdx = events.indexOf('encode:debug');
    expect(toneIdx).toBeGreaterThanOrEqual(0);
    expect(glassIdx).toBeGreaterThan(toneIdx);
    expect(hookIdx).toBeGreaterThan(glassIdx);
    expect(debugIdx).toBeGreaterThan(hookIdx);

    expect(observedOverlay).toHaveLength(1);
    expect(observedOverlay[0]).toEqual({
      hasOutputView: true,
      hasOutputTex: true,
      outputFormat: r.format,
      hasBackdrop: true,
      aliasesOutput: false,
    });
    expect(debugHadOutputView).toBe(false);
  });

  it('preserves post-tonemap outputView and backdrop after an explicit order-850 PostPass and clears before debug', async () => {
    const events: string[] = [];
    let glassOutputView: GPUTextureView | undefined;
    let postOutputView: GPUTextureView | undefined;
    let glassBackdropView: GPUTextureView | undefined;
    let debugOutputView: GPUTextureView | undefined;

    const postPass: RenderPass = {
      name: 'post',
      order: PASS_ORDER.post,
      async init() {},
      setRing() {},
      encode(ctx) {
        postOutputView = (ctx as HifiFrameContext).outputView;
        events.push('encode:post');
      },
      destroy() {},
    };
    const glassPass: RenderPass = {
      name: 'glass-hud',
      order: GLASS_HUD_PASS_ORDER,
      async init() {},
      setRing() {},
      encode(ctx) {
        const h = ctx as HifiFrameContext & { sceneBackdropView?: GPUTextureView };
        glassOutputView = h.outputView;
        glassBackdropView = h.sceneBackdropView;
        events.push('encode:glass-hud');
      },
      destroy() {},
    };
    const debugPass: RenderPass = {
      name: 'debug',
      order: PASS_ORDER.debug,
      async init() {},
      setRing() {},
      encode(ctx) {
        debugOutputView = (ctx as HifiFrameContext).outputView;
        events.push('encode:debug');
      },
      destroy() {},
    };

    const r = new Renderer({
      size: { width: 320, height: 180 },
      flags: new Set(),
      quality: 'low',
      gpu: makeFakeGpu(events),
      passes: [
        { id: 'post', module: { default: () => postPass } },
        { id: 'glass-hud', module: { default: () => glassPass } },
        { id: 'debug', module: { default: () => debugPass } },
      ],
    });
    renderers.push(r);
    r.addPostToneMapHook(() => {
      events.push('hook:postToneMap');
    });
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.includes('glass-hud'));

    events.length = 0;
    r.frame(100);

    expect(events.filter((e) => e.startsWith('encode:') || e.startsWith('hook:'))).toEqual([
      'encode:post',
      'encode:glass-hud',
      'hook:postToneMap',
      'encode:debug',
    ]);
    expect(postOutputView).toBeDefined();
    expect(glassOutputView).toBe(postOutputView);
    expect(glassBackdropView).toBeDefined();
    expect(glassBackdropView).not.toBe(glassOutputView);
    expect(debugOutputView).toBeUndefined();
  });

  it('auto-discovers pass.ts behind ?flags=glass-hud and produces GlassHudRenderPass (#5378)', () => {
    expect(GLASS_HUD_FLAG).toBe('glass-hud');
    expect(glassHudPassFlag).toBe('glass-hud');
    expect(PASS_METADATA['glass-hud']).toEqual({ flag: 'glass-hud' });
    const pass = glassHudPassFactory();
    expect(pass).toBeInstanceOf(GlassHudRenderPass);
    expect(pass.name).toBe('glass-hud');
  });
});
