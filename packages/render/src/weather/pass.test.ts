import { type FrameContext, PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { FlashLimitTarget, HifiFrameContext } from '../frame/hifi-hooks.ts';
import { FakeView } from '../frame/testing.ts';
import { wrapWeatherAbsS } from './model.ts';
import createWeatherPass, {
  WEATHER_SHADER_F16_WGSL,
  WEATHER_SHADER_WGSL,
  type WeatherPass,
} from './pass.ts';

function makeMockGpu() {
  const writeBuffer = vi.fn();
  const sharedEncoder = {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
  };
  const rpEncoder = {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
    end: vi.fn(),
  };
  const device = {
    features: new Set<string>(),
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
    createRenderPipelineAsync: vi.fn(async () => ({}) as GPURenderPipeline),
    createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    queue: { writeBuffer },
  } as unknown as GPUDevice;
  return { device, writeBuffer, sharedEncoder, rpEncoder };
}

describe('WeatherPass encode pre-writeBuffer & target guards', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('coalesces without standalone colorView/encoder and emits 0 writeBuffers on incomplete standalone or viewport frames', async () => {
    const gpu = makeMockGpu();
    const pass = createWeatherPass() as WeatherPass;
    const ring = debugRing();
    await pass.init(gpu.device, ring);
    pass.setDebugOverride({
      precipKind: 'rain',
      precipRate: 0.8,
      wetSurface: 0.4,
      lightningFlash: 0,
    });

    const baseCtx: HifiFrameContext = {
      device: gpu.device,
      encoder: {
        beginRenderPass: vi.fn(() => gpu.rpEncoder),
      } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: new FakeView() as unknown as FrameContext['view'],
      origin: { absS: 0, u: 0, h: 10 },
      ring,
      timeS: 5,
      dtS: 1 / 60,
      quality: 'high',
      width: 1280,
      height: 720,
    };

    // Missing frameUniforms / depthView / zero viewport -> 0 writeBuffer calls.
    pass.encode({ ...baseCtx, frameUniforms: undefined as unknown as GPUBuffer });
    expect(pass.lastDrawn).toBe(false);
    expect(gpu.writeBuffer).not.toHaveBeenCalled();

    pass.encode({ ...baseCtx, depthView: undefined as unknown as GPUTextureView });
    expect(pass.lastDrawn).toBe(false);
    expect(gpu.writeBuffer).not.toHaveBeenCalled();

    pass.encode({ ...baseCtx, width: 0, height: 0 });
    expect(pass.lastDrawn).toBe(false);
    expect(gpu.writeBuffer).not.toHaveBeenCalled();

    // Incomplete standalone (missing colorView or beginRenderPass) -> 0 writeBuffer calls.
    pass.encode({ ...baseCtx, colorView: undefined as unknown as GPUTextureView });
    expect(pass.lastDrawn).toBe(false);
    expect(gpu.writeBuffer).not.toHaveBeenCalled();

    pass.encode({ ...baseCtx, encoder: {} as unknown as GPUCommandEncoder });
    expect(pass.lastDrawn).toBe(false);
    expect(gpu.writeBuffer).not.toHaveBeenCalled();

    // Coalesced sharedColorPass works even when standalone colorView and encoder are absent.
    const coalescedCtx: HifiFrameContext = {
      ...baseCtx,
      colorView: undefined as unknown as GPUTextureView,
      encoder: undefined as unknown as GPUCommandEncoder,
      sharedColorPass: {
        hasDepth: false,
        encoder: gpu.sharedEncoder as unknown as GPURenderPassEncoder,
      },
    };
    pass.encode(coalescedCtx);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastCoalesced).toBe(true);
    expect(gpu.writeBuffer).toHaveBeenCalledTimes(1);
    expect(gpu.sharedEncoder.draw).toHaveBeenCalledWith(3, 1);

    pass.destroy();
  });

  it('hardens Metal 3 WGSL (zero bare normalize), numeric WebGPU bitflags, overflow-safe wrapWeatherAbsS, f16 fallback & 0-byte upload dedup', async () => {
    for (const src of [WEATHER_SHADER_WGSL, WEATHER_SHADER_F16_WGSL]) {
      const code = src.replace(/\/\/[^\n]*/g, '');
      expect(code).toContain('wxSafeNorm3');
      expect(code).toContain('wxSafeF16Vec3');
      expect(code).toContain('WEATHER_HDR_CAP_F32');
      expect(code).not.toMatch(/\bnormalize\s*\(/);
      expect(code).not.toMatch(/\bpow\s*\(/);
    }

    const C = 20_480;
    const hugeTs0 = 5 * 2 ** 1018;
    const wrappedHuge = wrapWeatherAbsS(hugeTs0, 88.25, C);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(C);
    expect(Object.is(wrapWeatherAbsS(0, -0, C), 0)).toBe(true);

    // Works with zero WebGPU globals stubbed AND falls back cleanly when shader-f16 pipeline fails
    vi.unstubAllGlobals();
    const gpu = makeMockGpu();
    let attempts = 0;
    const fallbackDevice = {
      ...gpu.device,
      features: new Set(['shader-f16']),
      createRenderPipelineAsync: vi.fn(async () => {
        attempts++;
        if (attempts === 1) throw new Error('simulated f16 compile error');
        return {} as GPURenderPipeline;
      }),
    } as unknown as GPUDevice;

    const pass = createWeatherPass() as WeatherPass;
    const ring: RingSpec = {
      ...debugRing(),
      star: undefined as unknown as RingSpec['star'],
    };
    await pass.init(fallbackDevice, ring);
    expect(pass.usingF16).toBe(false);

    pass.setReducedMotion(true);
    pass.setDebugOverride({
      precipKind: 'rain',
      precipRate: 0.75,
      wetSurface: 0.35,
      lightningFlash: 0,
    });
    const view = new FakeView();
    view.set({ ts0: hugeTs0, s: 120, u: 0, h: 10 }, true);
    const ctx: HifiFrameContext = {
      device: fallbackDevice,
      encoder: undefined as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: view as unknown as FrameContext['view'],
      origin: { absS: 0, u: 0, h: 10 },
      ring,
      timeS: 10,
      dtS: 1 / 60,
      quality: 'high',
      width: 1280,
      height: 720,
      sharedColorPass: {
        hasDepth: false,
        encoder: gpu.sharedEncoder as unknown as GPURenderPassEncoder,
      },
    };
    pass.encode(ctx);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastUploadedBytes).toBe(96);
    expect(gpu.writeBuffer).toHaveBeenCalledTimes(1);

    // Steady reducedMotion frame -> exact 0 uploaded bytes
    pass.encode({ ...ctx, timeS: 55 });
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(gpu.writeBuffer).toHaveBeenCalledTimes(1);

    pass.destroy();
  });

  it('calls PostPass.setFlashActive on lightning frames, clears on calm/skip/destroy, and preserves same-frame sibling flashes (#5000)', async () => {
    vi.unstubAllGlobals();
    const gpu = makeMockGpu();
    const pass = createWeatherPass() as WeatherPass;
    const ring = debugRing();
    await pass.init(gpu.device, ring);

    const setFlashActive = vi.fn();
    const mockPost: FlashLimitTarget = {
      name: 'post',
      order: PASS_ORDER.post,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setFlashActive,
    };
    const siblingPass: RenderPass = {
      name: 'sibling-flash',
      order: 400,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 10 }, true);

    const mkCtx = (frameSeq: number): HifiFrameContext => ({
      device: gpu.device,
      encoder: {
        beginRenderPass: vi.fn(() => gpu.rpEncoder),
      } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: view as unknown as FrameContext['view'],
      origin: { absS: 0, u: 0, h: 10 },
      ring,
      timeS: frameSeq * 0.1,
      dtS: 0.1,
      quality: 'high',
      width: 1280,
      height: 720,
      frameSeq,
      passes: [siblingPass, pass, mockPost],
    });

    // Calm frame before any weather flash must not touch PostPass.
    pass.setDebugOverride({ precipKind: 'none', precipRate: 0, wetSurface: 0, lightningFlash: 0 });
    pass.encode(mkCtx(1));
    expect(setFlashActive).not.toHaveBeenCalled();

    // Active lightning flash calls setFlashActive(true) and marks context.
    pass.setDebugOverride({
      precipKind: 'rain',
      precipRate: 0.85,
      wetSurface: 0.4,
      lightningFlash: 0.12,
    });
    const flashCtx = mkCtx(2);
    pass.encode(flashCtx);
    expect(pass.lastDrawn).toBe(true);
    expect(flashCtx.flashActive).toBe(true);
    expect(setFlashActive).toHaveBeenLastCalledWith(true);

    // Rain continues with lightning=0 -> clears flash to false cleanly.
    pass.setDebugOverride({
      precipKind: 'rain',
      precipRate: 0.85,
      wetSurface: 0.4,
      lightningFlash: 0,
    });
    pass.encode(mkCtx(3));
    expect(setFlashActive).toHaveBeenLastCalledWith(false);

    // Lightning followed by early calm skip also clears flash cleanly.
    pass.setDebugOverride({
      precipKind: 'rain',
      precipRate: 0.85,
      wetSurface: 0.4,
      lightningFlash: 0.14,
    });
    pass.encode(mkCtx(4));
    expect(setFlashActive).toHaveBeenLastCalledWith(true);

    pass.setDebugOverride({ precipKind: 'none', precipRate: 0, wetSurface: 0, lightningFlash: 0 });
    pass.encode(mkCtx(5));
    expect(pass.lastDrawn).toBe(false);
    expect(setFlashActive).toHaveBeenLastCalledWith(false);

    // If another source flashed on the same frameSeq, calm weather must preserve true.
    pass.setDebugOverride({
      precipKind: 'rain',
      precipRate: 0.85,
      wetSurface: 0.4,
      lightningFlash: 0.12,
    });
    pass.encode(mkCtx(6));
    expect(setFlashActive).toHaveBeenLastCalledWith(true);

    const sharedCtx = mkCtx(7);
    sharedCtx.flashActive = true;
    sharedCtx.flashFrameSeq = 7;
    sharedCtx.flashSource = siblingPass;
    pass.setDebugOverride({ precipKind: 'none', precipRate: 0, wetSurface: 0, lightningFlash: 0 });
    pass.encode(sharedCtx);
    expect(sharedCtx.flashActive).toBe(true);
    expect(setFlashActive).toHaveBeenLastCalledWith(true);

    // Destroying mid-flash also releases PostPass flash state cleanly.
    pass.setDebugOverride({
      precipKind: 'rain',
      precipRate: 0.85,
      wetSurface: 0.4,
      lightningFlash: 0.12,
    });
    pass.encode(mkCtx(8));
    expect(setFlashActive).toHaveBeenLastCalledWith(true);
    pass.destroy();
    expect(setFlashActive).toHaveBeenLastCalledWith(false);
  });
});
