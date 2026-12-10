// Unit tests covering SkyPass option defaults, encoder/resource guards, coalescing fallback,
// and async-only pipeline devices.
import { emptyViewState, type FrameContext, type RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { createSkyPass, SKY_HDR_CAP, SKY_SHADER_F16_WGSL, SKY_SHADER_WGSL } from './pass.ts';

function installWebGpuGlobals(): void {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
    UNIFORM: 64,
    COPY_DST: 8,
  });
  vi.stubGlobal('GPUTextureUsage', {
    TEXTURE_BINDING: 4,
    COPY_DST: 2,
  });
}

function makeSkyMockDevice(opts: { f16?: boolean; includeSyncPipeline?: boolean } = {}) {
  installWebGpuGlobals();
  const f16 = opts.f16 ?? true;
  const includeSync = opts.includeSyncPipeline ?? true;
  const writeBuffer = vi.fn();
  const createBindGroup = vi.fn(() => ({ label: 'sky.bg' }) as unknown as GPUBindGroup);
  const createRenderPipelineAsync = vi.fn(
    async (desc: GPURenderPipelineDescriptor) =>
      ({ label: desc.label ?? 'sky.async' }) as unknown as GPURenderPipeline,
  );
  const createRenderPipeline = vi.fn(
    (desc: GPURenderPipelineDescriptor) =>
      ({ label: desc.label ?? 'sky.sync' }) as unknown as GPURenderPipeline,
  );

  const deviceObj: Record<string, unknown> = {
    features: new Set(f16 ? ['shader-f16'] : []),
    limits: { maxTextureDimension2D: 8192 },
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createShaderModule: vi.fn((desc: GPUShaderModuleDescriptor) => ({
      label: desc.label,
      code: desc.code,
    })),
    createRenderPipelineAsync,
    createBindGroup,
    createSampler: vi.fn(() => ({}) as GPUSampler),
    createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
    createTexture: vi.fn(() => ({
      createView: () => ({}) as GPUTextureView,
      destroy: vi.fn(),
    })),
    queue: {
      writeBuffer,
      writeTexture: vi.fn(),
    },
  };
  if (includeSync) {
    deviceObj.createRenderPipeline = createRenderPipeline;
  }

  return {
    device: deviceObj as unknown as GPUDevice,
    writeBuffer,
    createBindGroup,
    createRenderPipelineAsync,
    createRenderPipeline,
  };
}

function makeStandaloneEncoder() {
  const draws: number[] = [];
  const viewports: number[][] = [];
  const encoder = {
    beginRenderPass: vi.fn(() => ({
      setViewport: (...args: number[]) => viewports.push(args),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: (count: number) => draws.push(count),
      end: vi.fn(),
    })),
  } as unknown as GPUCommandEncoder;
  return { encoder, draws, viewports };
}

function makeBaseCtx(device: GPUDevice, ring: RingSpec, encoder: GPUCommandEncoder): FrameContext {
  return {
    device,
    encoder,
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: {} as GPUBuffer,
    width: 1280,
    height: 720,
    quality: 'high',
    timeS: 25,
    ring,
    view: { ...emptyViewState(), h: 120, fovRad: 1.0, timeS: 25 },
    origin: { absS: 0, u: 0, h: 120 },
  };
}

describe('SkyPass unit lifecycle, guards, and option behavior', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tracks shader-f16, HDR cap, and reducedMotion freeze cleanly', async () => {
    expect(SKY_HDR_CAP).toBe(42.0);
    expect(SKY_SHADER_WGSL.startsWith('enable f16;\n')).toBe(false);
    expect(SKY_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(SKY_SHADER_F16_WGSL).toContain('alias hf = f16;');

    const mock = makeSkyMockDevice({ f16: true });
    const pass = createSkyPass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);

    const ring = debugRing();
    await pass.init(mock.device, ring);
    expect(pass.usingF16).toBe(true);

    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('skips uniform writes and bind-group creates on missing frame handles and falls back cleanly if sharedColorPass lacks encoder', async () => {
    const mock = makeSkyMockDevice({ f16: true });
    const ring = debugRing();
    const pass = createSkyPass();
    await pass.init(mock.device, ring);
    mock.writeBuffer.mockClear();
    mock.createBindGroup.mockClear();

    const { encoder, draws } = makeStandaloneEncoder();
    const baseCtx = makeBaseCtx(mock.device, ring, encoder);

    // 1. Missing frameUniforms / colorView / depthView / beginRenderPass without sharedColorPass.
    pass.encode({ ...baseCtx, frameUniforms: undefined as unknown as GPUBuffer });
    pass.encode({ ...baseCtx, colorView: undefined as unknown as GPUTextureView });
    pass.encode({ ...baseCtx, depthView: undefined as unknown as GPUTextureView });
    pass.encode({ ...baseCtx, encoder: {} as unknown as GPUCommandEncoder });
    pass.encode({
      ...baseCtx,
      encoder: {} as unknown as GPUCommandEncoder,
      sharedColorPass: {
        encoder: undefined as unknown as GPURenderPassEncoder,
        hasDepth: true,
      },
    } as unknown as HifiFrameContext);

    expect(mock.writeBuffer).not.toHaveBeenCalled();
    expect(mock.createBindGroup).not.toHaveBeenCalled();
    expect(draws).toHaveLength(0);

    // 2. sharedColorPass with hasDepth=true but missing .encoder falls back safely to standalone beginRenderPass.
    pass.encode({
      ...baseCtx,
      sharedColorPass: {
        encoder: undefined as unknown as GPURenderPassEncoder,
        hasDepth: true,
      },
    } as unknown as HifiFrameContext);
    expect(mock.writeBuffer).toHaveBeenCalledTimes(1);
    expect(mock.createBindGroup).toHaveBeenCalledTimes(1);
    expect(draws).toEqual([3]);

    // 3. Valid coalesced sharedColorPass with .encoder does not open standalone render pass.
    const sharedDraws: number[] = [];
    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: (c: number) => sharedDraws.push(c),
    } as unknown as GPURenderPassEncoder;
    const standalonePassCount = (encoder.beginRenderPass as ReturnType<typeof vi.fn>).mock.calls
      .length;
    pass.encode({
      ...baseCtx,
      sharedColorPass: { encoder: sharedEnc, hasDepth: true },
    } as unknown as HifiFrameContext);
    expect(sharedDraws).toEqual([3]);
    expect((encoder.beginRenderPass as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      standalonePassCount,
    );

    pass.destroy();
  });

  it('draws safely via precompiled pipeline fallback on async-only devices without synchronous createRenderPipeline', async () => {
    const mock = makeSkyMockDevice({ f16: false, includeSyncPipeline: false });
    const ring = debugRing();
    const pass = createSkyPass();
    await pass.init(mock.device, ring);

    const { encoder, draws } = makeStandaloneEncoder();
    // Outside view (negative h) activates specialized camInside=false branch.
    const exteriorCtx: FrameContext = {
      ...makeBaseCtx(mock.device, ring, encoder),
      view: { ...emptyViewState(), h: -500, fovRad: 1.0, timeS: 10 },
      origin: { absS: 0, u: 0, h: -500 },
    };
    pass.encode(exteriorCtx);
    expect(draws).toEqual([3]);

    pass.destroy();
  });
});
