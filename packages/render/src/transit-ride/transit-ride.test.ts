// Unit tests for render-transit-ride uniform packing, WCAG clamp, dynres viewport, and lifecycle.
import { fromAbsS, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  buildTransitRideShaderWgsl,
  createTransitRidePass,
  flag,
  TRANSIT_RIDE_HDR_CAP,
  TRANSIT_RIDE_PASS_ORDER,
  TRANSIT_RIDE_SHADER_F16_WGSL,
  TRANSIT_RIDE_SHADER_WGSL,
  TransitRidePass,
} from './pass.ts';
import {
  computeTransitRideUniformsInto,
  createTransitRidePackResult,
  isTransitRidePosInOneillWindow,
  TRANSIT_REDUCED_MOTION_HZ,
  TRANSIT_RIDE_FLAG,
  TRANSIT_RIDE_UNIFORM_FLOATS,
  TRANSIT_WCAG_MAX_FLICKER_HZ,
  type TransitRideInput,
  transitRideOneillBandPairCount,
} from './types.ts';

function stubWebGpuGlobals(): void {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
    UNIFORM: 64,
    COPY_DST: 8,
  });
}

function makeMockDevice(
  options: { failBuffer?: boolean; delayPipeline?: Promise<void>; hasF16?: boolean } = {},
) {
  const device = {
    features: new Set(options.hasF16 ? ['shader-f16'] : []),
    createShaderModule: vi.fn(() => ({})),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createRenderPipelineAsync: vi.fn(async () => {
      await options.delayPipeline;
      return {};
    }),
    createBindGroup: vi.fn(() => ({})),
    createBuffer: vi.fn(() => {
      if (options.failBuffer) throw new Error('OOM');
      return { destroy: vi.fn() };
    }),
    queue: { writeBuffer: vi.fn() },
  };
  return { device: device as unknown as GPUDevice, raw: device };
}

function sampleRide(overrides: Partial<TransitRideInput> = {}): TransitRideInput {
  return {
    phase: 'riding',
    direction: 'anti-spinward',
    isRimExpress: false,
    progress: 0.45,
    visualSpeedMps: 650_000,
    effectiveG: 0.9,
    weightless: false,
    altitudeM: -120,
    flicker: {
      sunVisible: 0.85,
      flickerHz: 18,
      bandPhase: 0.25,
      safePulseGain: 1.0,
      epilepsySafeClamped: true,
    },
    ...overrides,
  };
}

describe('render-transit-ride CPU packing and pass lifecycle', () => {
  beforeEach(() => stubWebGpuGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('skips idle/null rides at zero GPU cost', () => {
    const out = new Float32Array(TRANSIT_RIDE_UNIFORM_FLOATS);
    const res = createTransitRidePackResult();

    computeTransitRideUniformsInto(out, null, 10, false, res);
    expect(res.shouldDraw).toBe(false);

    computeTransitRideUniformsInto(out, sampleRide({ phase: 'idle' }), 10, false, res);
    expect(res.shouldDraw).toBe(false);
  });

  it('clamps shadow-square flicker below WCAG 3 Hz limit and supports weightless rim-express', () => {
    const out = new Float32Array(TRANSIT_RIDE_UNIFORM_FLOATS);
    const res = createTransitRidePackResult();

    // High raw flicker rate clamps to <= 2.5 Hz and <= 0.22 alpha.
    computeTransitRideUniformsInto(out, sampleRide(), 12, false, res);
    expect(res.shouldDraw).toBe(true);
    expect(res.clampedFlickerHz).toBe(TRANSIT_WCAG_MAX_FLICKER_HZ);
    expect(res.clampedPulseAlpha).toBeLessThanOrEqual(0.2201);
    expect(out[4]).toBe(-1); // anti-spinward sign

    // Weightless rim-express activates rim halo and respects reduced-motion <= 1.5 Hz / <= 0.08 alpha.
    computeTransitRideUniformsInto(
      out,
      sampleRide({
        isRimExpress: true,
        effectiveG: 0.01,
        weightless: true,
        altitudeM: 120_000,
      }),
      12,
      true,
      res,
    );
    expect(res.clampedFlickerHz).toBe(TRANSIT_REDUCED_MOTION_HZ);
    expect(res.clampedPulseAlpha).toBeLessThanOrEqual(0.0801);
    expect(res.weightlessFactor).toBeGreaterThan(0.5);
    expect(out[1]).toBe(1); // isRimExpress
    expect(out[9]).toBe(1); // reducedMotion
  });

  it('sizes coalesced sharedColorPass from internal targets, clears attachment view, and guards async init', async () => {
    expect(flag).toBe(TRANSIT_RIDE_FLAG);
    expect(TRANSIT_RIDE_PASS_ORDER).toBe(328);

    const { device, raw } = makeMockDevice();
    const pass = new TransitRidePass();
    await pass.init(device, debugRing());
    pass.setRideTelemetry(sampleRide({ isRimExpress: true, weightless: true, effectiveG: 0 }));

    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const sharedEnc = {
      setViewport,
      setScissorRect,
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    const baseCtx = {
      frame: 1,
      timeS: 20,
      width: 1920,
      height: 1080,
      quality: 'high',
      ring: debugRing(),
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      colorView: { label: 'swap' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false },
      targets: { internalWidth: 960, internalHeight: 540 },
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastCoalesced).toBe(true);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(sharedEnc.draw).toHaveBeenCalledWith(3);

    // Standalone failure still calls applySharedColorViewport, rp.end(), and clears #colorAttachment.view.
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const throwingRp = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(() => {
        throw new Error('encode boom');
      }),
      end: vi.fn(),
    };
    const standaloneEncoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return throwingRp;
      }),
    } as unknown as GPUCommandEncoder;

    expect(() =>
      pass.encode({
        ...baseCtx,
        sharedColorPass: undefined,
        targets: { internalWidth: 960, internalHeight: 540 },
        encoder: standaloneEncoder,
      } as unknown as HifiFrameContext),
    ).toThrow('encode boom');
    expect(throwingRp.setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(throwingRp.setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(throwingRp.end).toHaveBeenCalledTimes(1);
    const firstAtt = capturedDesc?.colorAttachments
      ? Array.from(capturedDesc.colorAttachments)[0]
      : undefined;
    expect(firstAtt?.view).toBeUndefined();

    // Idle ride skips GPU work cleanly.
    pass.setRideTelemetry(null);
    pass.encode({ ...baseCtx, sharedColorPass: undefined } as unknown as HifiFrameContext);
    expect(pass.lastActive).toBe(false);
    expect(raw.queue.writeBuffer).toHaveBeenCalledTimes(2);
    pass.destroy();

    // Async destroy cancellation + buffer error cleanup.
    let resolvePipe!: () => void;
    const delayPipeline = new Promise<void>((r) => {
      resolvePipe = r;
    });
    const slow = makeMockDevice({ delayPipeline });
    const pass2 = new TransitRidePass();
    const p = pass2.init(slow.device, debugRing());
    pass2.destroy();
    resolvePipe();
    await p;
    expect(slow.raw.createBuffer).not.toHaveBeenCalled();

    const fail = makeMockDevice({ failBuffer: true });
    await expect(pass2.init(fail.device, debugRing())).rejects.toThrow('OOM');
  });

  it('supports sync createRenderPipeline fallback, partial-targets fallback, isolated destroy/end cleanup, and missing flicker (#1711)', async () => {
    // 1. Missing/partial flicker never throws in computeTransitRideUniformsInto.
    const out = new Float32Array(TRANSIT_RIDE_UNIFORM_FLOATS);
    const res = createTransitRidePackResult();
    const noFlicker = {
      ...sampleRide(),
      flicker: undefined as unknown as TransitRideInput['flicker'],
    };
    computeTransitRideUniformsInto(out, noFlicker, 15, false, res);
    expect(res.shouldDraw).toBe(true);
    expect(res.clampedFlickerHz).toBe(0);
    expect(res.clampedPulseAlpha).toBe(0);

    // 2. Sync createRenderPipeline fallback works when createRenderPipelineAsync is absent.
    const { device, raw } = makeMockDevice();
    (raw as unknown as Record<string, unknown>).createRenderPipelineAsync = undefined;
    const syncDescs: GPURenderPipelineDescriptor[] = [];
    const syncPipe = vi.fn((desc: GPURenderPipelineDescriptor) => {
      syncDescs.push(desc);
      return { label: desc.label ?? 'sync-transit-ride' };
    });
    (raw as unknown as Record<string, unknown>).createRenderPipeline = syncPipe;
    const throwingBufDestroy = vi.fn(() => {
      throw new Error('lost-device buffer destroy');
    });
    raw.createBuffer = vi.fn(() => ({ destroy: throwingBufDestroy }));

    const pass = new TransitRidePass();
    await pass.init(device, debugRing());
    expect(syncPipe).toHaveBeenCalledTimes(2);
    expect(syncDescs[0]?.depthStencil).toBeUndefined();
    expect(syncDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);
    expect(syncDescs[1]?.depthStencil?.depthCompare).toBe('always');
    pass.setRideTelemetry(sampleRide());

    // 3. Partial/non-finite targets.internalWidth/Height fall back to ctx.width/height.
    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const sharedEnc = {
      setViewport,
      setScissorRect,
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const baseCtx = {
      frame: 1,
      timeS: 20,
      width: 1920,
      height: 1080,
      quality: 'high',
      ring: debugRing(),
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      colorView: { label: 'swap' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false },
      targets: { internalWidth: 0, internalHeight: Number.NaN },
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    expect(pass.lastCoalesced).toBe(true);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 1920, 1080, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 1920, 1080);

    // Writable depth host falls back standalone; read-only depth host coalesces cleanly (#2080).
    let standaloneBeginCount = 0;
    const standaloneEncoder = {
      beginRenderPass: vi.fn(() => {
        standaloneBeginCount++;
        return {
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        };
      }),
    } as unknown as GPUCommandEncoder;
    pass.encode({
      ...baseCtx,
      encoder: standaloneEncoder,
      sharedColorPass: { encoder: sharedEnc, hasDepth: true },
    } as unknown as HifiFrameContext);
    expect(pass.lastCoalesced).toBe(false);
    expect(standaloneBeginCount).toBe(1);

    pass.encode({
      ...baseCtx,
      encoder: standaloneEncoder,
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext);
    expect(pass.lastCoalesced).toBe(true);
    expect(standaloneBeginCount).toBe(1);

    // 4. Throwing rp.end() still clears #colorAttachment.view in nested finally.
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const endThrowingEncoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return {
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(() => {
            throw new Error('end boom');
          }),
        };
      }),
    } as unknown as GPUCommandEncoder;
    expect(() =>
      pass.encode({
        ...baseCtx,
        sharedColorPass: undefined,
        targets: undefined,
        encoder: endThrowingEncoder,
      } as unknown as HifiFrameContext),
    ).toThrow('end boom');
    const firstAtt = capturedDesc?.colorAttachments
      ? Array.from(capturedDesc.colorAttachments)[0]
      : undefined;
    expect(firstAtt?.view).toBeUndefined();

    // 5. Throwing paramsBuffer.destroy() in destroy() is isolated and still resets pass state.
    expect(() => pass.destroy()).not.toThrow();
    expect(throwingBufDestroy).toHaveBeenCalledTimes(1);
    expect(pass.lastActive).toBe(false);
  });

  it('gates sector hashes, inner rim smoothstep, and far-depth flicker math in WGSL (#736)', () => {
    const sectorGate = TRANSIT_RIDE_SHADER_WGSL.indexOf('if (sectorLocal < 0.34)');
    const hashCall = TRANSIT_RIDE_SHADER_WGSL.indexOf('trHash1(sectorId)');
    expect(sectorGate).toBeGreaterThan(-1);
    expect(hashCall).toBeGreaterThan(sectorGate);
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('if (r2 > 0.3025)');
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('if (sceneDepth < 0.015)');
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('override TR_USE_SPEC: bool = false;');
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('override TR_IS_RIM: bool = false;');
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('override TR_HAS_STREAKS: bool = true;');
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('override TR_HAS_RIM_HALO: bool = true;');
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('override TR_HAS_FLICKER: bool = true;');
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('fn trFastAtan2Turns(');
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('screenScale: vec4<f32>');
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('bandCol: vec4<f32>');
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('rimTubeRgb: vec4<f32>');
    expect(TRANSIT_RIDE_SHADER_WGSL).toContain('streakTubeRgb: vec4<f32>');
  });

  it('lazily specializes pipelines, writes 144B derived uniforms, and isolates destroy()', async () => {
    const { device, raw } = makeMockDevice();
    const pipeDescs: GPURenderPipelineDescriptor[] = [];
    let pipeId = 0;
    const baseDepthless = { id: 'base-depthless' };
    const baseReadOnly = { id: 'base-ro' };
    const specDepthless = { id: 'spec-depthless' };
    const specReadOnly = { id: 'spec-ro' };
    const createdPipelines = [baseDepthless, baseReadOnly, specDepthless, specReadOnly];
    const asyncPipeMock = vi.fn(async (desc: GPURenderPipelineDescriptor) => {
      pipeDescs.push(desc);
      return createdPipelines[pipeId++] ?? { id: `extra-${pipeId}` };
    });
    (raw as unknown as Record<string, unknown>).createRenderPipelineAsync = asyncPipeMock;

    const pass = new TransitRidePass();
    await pass.init(device, debugRing());
    expect(asyncPipeMock).toHaveBeenCalledTimes(2);
    expect(raw.createBuffer).toHaveBeenCalledWith(expect.objectContaining({ size: 144 }));
    expect(pipeDescs[0]?.fragment?.constants).toBeUndefined();

    const setPipeline = vi.fn();
    const rp = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline,
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    };
    const encoder = { beginRenderPass: vi.fn(() => rp) } as unknown as GPUCommandEncoder;
    const ctx = {
      frame: 1,
      timeS: 20,
      width: 2560,
      height: 1440,
      quality: 'high',
      ring: debugRing(),
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder,
      colorView: { label: 'swap' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
    } as unknown as HifiFrameContext;

    pass.setRideTelemetry({
      ...sampleRide(),
      isRimExpress: true,
      weightless: true,
      effectiveG: 0,
      flicker: { sunVisible: 0, flickerHz: 0, bandPhase: 0, safePulseGain: 0 },
    });

    // Zero or invalid extent skips without drawing or compiling specialized pipelines.
    pass.encode({ ...ctx, width: 0, height: 0 } as unknown as HifiFrameContext);
    expect(pass.lastActive).toBe(false);
    expect(asyncPipeMock).toHaveBeenCalledTimes(2);

    // First valid frame uses baseline fallback and kicks off lazy async specialization.
    pass.encode(ctx);
    expect(setPipeline).toHaveBeenLastCalledWith(baseDepthless);
    expect(asyncPipeMock).toHaveBeenCalledTimes(3);
    expect(pipeDescs[2]?.fragment?.constants).toEqual({
      TR_USE_SPEC: 1,
      TR_IS_RIM: 1,
      TR_HAS_STREAKS: 1,
      TR_HAS_RIM_HALO: 1,
      TR_HAS_FLICKER: 0,
    });

    const writeData = raw.queue.writeBuffer.mock.calls[0]?.[2] as Float32Array;
    expect(writeData).toBeInstanceOf(Float32Array);
    expect(writeData.length).toBe(36);
    expect(writeData[24]).toBeCloseTo(1 / 2560, 7);
    expect(writeData[25]).toBeCloseTo(1 / 1440, 7);
    expect(writeData[26]).toBeCloseTo(2560 / 1440, 6);

    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(asyncPipeMock).toHaveBeenCalledTimes(4);

    // Steady-state frame swaps to cached specialized pipeline with 0 extra compilations.
    pass.encode(ctx);
    expect(setPipeline).toHaveBeenLastCalledWith(specDepthless);
    expect(asyncPipeMock).toHaveBeenCalledTimes(4);

    // Preempted specialization after destroy() must not resurrect or reject.
    let resolveDelayed!: () => void;
    const delayPipeline = new Promise<void>((r) => {
      resolveDelayed = r;
    });
    const delayed = makeMockDevice({ delayPipeline });
    const pass2 = new TransitRidePass();
    const pInit = pass2.init(delayed.device, debugRing());
    pass2.destroy();
    resolveDelayed();
    await expect(pInit).resolves.toBeUndefined();
    expect(delayed.raw.createBuffer).not.toHaveBeenCalled();

    pass.destroy();
  });

  it('opts into f16 only when device supports shader-f16, packs v2 tube-rib/skylight/cylinder/reducedMotion uniforms, applies 5-arg standalone viewport, and guards missing frameUniforms', async () => {
    expect(TRANSIT_RIDE_HDR_CAP).toBeLessThanOrEqual(0.42);
    expect(TRANSIT_RIDE_SHADER_WGSL).not.toContain('enable f16;');
    expect(buildTransitRideShaderWgsl(false)).not.toContain('enable f16;');
    const f16Wgsl = buildTransitRideShaderWgsl(true);
    expect(f16Wgsl).toBe(TRANSIT_RIDE_SHADER_F16_WGSL);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias trf16 = f16;');
    expect(f16Wgsl).toContain('trFastAtan2Turns');
    for (const wgsl of [TRANSIT_RIDE_SHADER_WGSL, TRANSIT_RIDE_SHADER_F16_WGSL]) {
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(fwidth|dpdx|dpdy)\s*\(/);
      for (const m of wgsl.matchAll(
        /\bsmoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    const { device, raw } = makeMockDevice({ hasF16: true });
    const pass = new TransitRidePass();
    await pass.init(device, debugRing());
    expect(pass.usingF16).toBe(true);
    expect(raw.createShaderModule).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'transit-ride.f16' }),
    );
    const shaderCode = (
      (raw.createShaderModule.mock.calls as unknown[][])[0]?.[0] as { code?: string } | undefined
    )?.code;
    expect(shaderCode).toContain('enable f16;');
    const layoutEntries = (
      (raw.createBindGroupLayout.mock.calls as unknown[][])[0]?.[0] as
        | { entries?: Array<{ binding: number; visibility: number }> }
        | undefined
    )?.entries;
    expect(layoutEntries?.[1]?.visibility).toBe(3); // VERTEX | FRAGMENT for hoisted p

    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const draw = vi.fn();
    const beginRenderPass = vi.fn(() => ({
      setViewport,
      setScissorRect,
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw,
      end: vi.fn(),
    }));
    const cylRing = { ...debugRing(), ends: 'caps' as const, bands: 6 };
    const baseCtx = {
      frame: 1,
      timeS: 42.5,
      width: 1920,
      height: 1080,
      quality: 'high',
      ring: cylRing,
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: { beginRenderPass } as unknown as GPUCommandEncoder,
      colorView: { label: 'swap' } as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      targets: { internalWidth: 1280, internalHeight: 720 },
    } as unknown as HifiFrameContext;

    pass.setRideTelemetry(sampleRide({ isRimExpress: false }));

    // Missing frameUniforms skips cleanly.
    pass.encode({
      ...baseCtx,
      frameUniforms: undefined as unknown as GPUBuffer,
    } as HifiFrameContext);
    expect(pass.lastActive).toBe(false);
    expect(beginRenderPass).not.toHaveBeenCalled();

    // Under-floor tube on O'Neill cylinder enables skylightGain (u[23]), isCylinder (u[27]), ribGain (u[31]), live animTimeS (u[35]), and 5-arg standalone viewport.
    let lastUpload: Float32Array | null = null;
    raw.queue.writeBuffer.mockImplementation((_b: unknown, _o: unknown, data: Float32Array) => {
      lastUpload = new Float32Array(data);
    });
    pass.encode(baseCtx);
    expect(pass.lastActive).toBe(true);
    expect(pass.usingF16).toBe(true);
    expect(beginRenderPass).toHaveBeenCalledTimes(1);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(lastUpload?.[23]).toBeGreaterThan(0.1);
    expect(lastUpload?.[27]).toBe(1);
    expect(lastUpload?.[31]).toBeGreaterThan(0.1);
    expect(lastUpload?.[35]).toBeCloseTo(42.5, 4);

    // Reduced motion freezes animTimeS (u[35]) to exact 0.
    pass.setReducedMotion(true);
    pass.encode({ ...baseCtx, timeS: 102.5 } as unknown as HifiFrameContext);
    expect(lastUpload?.[35]).toBe(0);

    // Rim-express disables under-floor skylightGain (u[23] === 0) while keeping rim pylon ribGain (u[31] > 0).
    pass.setReducedMotion(false);
    pass.setRideTelemetry(sampleRide({ isRimExpress: true, weightless: true, effectiveG: 0 }));
    pass.encode({ ...baseCtx, ring: debugRing() } as unknown as HifiFrameContext);
    expect(lastUpload?.[23]).toBe(0);
    expect(lastUpload?.[27]).toBe(0);
    expect(lastUpload?.[31]).toBeGreaterThan(0.1);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('initializes without WebGPU globals and guards invalid standalone encoders before writeBuffer', async () => {
    vi.unstubAllGlobals();
    const { device, raw } = makeMockDevice({ hasF16: false });
    const pass = new TransitRidePass();
    await pass.init(device, debugRing());
    pass.setRideTelemetry(sampleRide());

    const baseCtx = {
      frame: 1,
      timeS: 10,
      width: 1280,
      height: 720,
      quality: 'high',
      ring: debugRing(),
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    expect(raw.queue.writeBuffer).not.toHaveBeenCalled();

    const draw = vi.fn();
    pass.encode({
      ...baseCtx,
      sharedColorPass: {
        encoder: {
          setViewport() {},
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          draw,
        } as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
    } as unknown as HifiFrameContext);
    expect(raw.queue.writeBuffer).toHaveBeenCalledTimes(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(draw).toHaveBeenCalledWith(3);
    pass.destroy();
  });

  it('enforces NaN-safe f32 HDR cap, depthTex bounds clamp, defaulted Option B 3L+3W helpers, tracked pipelines & 0-byte reducedMotion upload skip', async () => {
    expect(TRANSIT_RIDE_HDR_CAP).toBe(0.42);
    for (const src of [TRANSIT_RIDE_SHADER_WGSL, TRANSIT_RIDE_SHADER_F16_WGSL]) {
      expect(src).toContain('fn clampTransitRideHdr(rgb: vec3<f32>) -> vec3<f32>');
      expect(src).toContain('vec3<f32>(1e20)');
      expect(src).toContain('textureDimensions(depthTex, 0)');
      expect(src).toContain('0.0, 64.0');
      const codeOnly = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(codeOnly).not.toMatch(/\bpow\s*\(/);
      expect(codeOnly).not.toMatch(/\b(dFdx|dFdy|dpdx|dpdy|fwidth)\s*\(/);
    }

    const base = debugRing();
    const defaultedOptionB: RingSpec = {
      ...base,
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 20_480,
      radiusM: 3260,
    };
    const nanOptionB = { ...defaultedOptionB, bands: Number.NaN } as unknown as RingSpec;
    const optionA: RingSpec = { ...defaultedOptionB, bands: 1 };

    expect(transitRideOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(transitRideOneillBandPairCount(nanOptionB)).toBe(3);
    expect(transitRideOneillBandPairCount(optionA)).toBe(0);
    expect(transitRideOneillBandPairCount(base)).toBe(0);

    const landPos = fromAbsS(1600, defaultedOptionB.circumferenceM, 0, 10);
    const windowPos = fromAbsS(5120, defaultedOptionB.circumferenceM, 0, 10);
    const wrappedWindowPos = { ts0: 1, s: 5120 - TILE_BASE_M, u: 0, h: 10 };
    const seamPos = fromAbsS(3400, defaultedOptionB.circumferenceM, 0, 10);

    expect(isTransitRidePosInOneillWindow(defaultedOptionB, landPos)).toBe(false);
    expect(isTransitRidePosInOneillWindow(defaultedOptionB, windowPos)).toBe(true);
    expect(isTransitRidePosInOneillWindow(defaultedOptionB, wrappedWindowPos)).toBe(true);
    expect(isTransitRidePosInOneillWindow(defaultedOptionB, seamPos)).toBe(true);
    expect(isTransitRidePosInOneillWindow(optionA, windowPos)).toBe(false);

    // Named factory options + usingF16 / lastUsedF16 reset + waitForPendingPipelines + 0-byte reducedMotion upload skip.
    const { device, raw } = makeMockDevice({ hasF16: true });
    const pass = createTransitRidePass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    await pass.init(device, defaultedOptionB);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

    pass.setRideTelemetry(sampleRide({ isRimExpress: false }));
    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const ctx = {
      frame: 1,
      timeS: 10,
      width: 1280,
      height: 720,
      quality: 'high',
      ring: defaultedOptionB,
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false },
    } as unknown as HifiFrameContext;

    pass.encode(ctx);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(raw.queue.writeBuffer).toHaveBeenCalledTimes(1);
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    // Second frame with advancing timeS under reducedMotion === true uploads 0 bytes!
    pass.encode({ ...ctx, timeS: 95 } as unknown as HifiFrameContext);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(raw.queue.writeBuffer).toHaveBeenCalledTimes(1);

    // Turning reducedMotion off immediately resumes uniform upload.
    pass.setReducedMotion(false);
    pass.encode({ ...ctx, timeS: 96 } as unknown as HifiFrameContext);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(raw.queue.writeBuffer).toHaveBeenCalledTimes(2);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('ignores stale-generation specialized pipeline .finally() across destroy() -> init()', async () => {
    const { device, raw } = makeMockDevice();
    let specWave = 0;
    let releaseGen1!: () => void;
    let releaseGen2!: () => void;
    const gen1Gate = new Promise<void>((resolve) => {
      releaseGen1 = resolve;
    });
    const gen2Gate = new Promise<void>((resolve) => {
      releaseGen2 = resolve;
    });
    let gen1Calls = 0;
    let gen2Calls = 0;

    (raw as unknown as Record<string, unknown>).createRenderPipelineAsync = vi.fn(
      async (desc: GPURenderPipelineDescriptor) => {
        if (desc.fragment?.constants) {
          if (specWave === 1) {
            gen1Calls++;
            await gen1Gate;
            return { label: 'stale-gen1' } as unknown as GPURenderPipeline;
          }
          gen2Calls++;
          await gen2Gate;
          return { label: 'fresh-gen2' } as unknown as GPURenderPipeline;
        }
        return { label: 'base' } as unknown as GPURenderPipeline;
      },
    );

    const pass = new TransitRidePass();
    await pass.init(device, debugRing());
    pass.setRideTelemetry(sampleRide({ isRimExpress: false }));

    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const ctx = {
      frame: 1,
      timeS: 10,
      width: 1280,
      height: 720,
      quality: 'high',
      ring: debugRing(),
      view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1 },
      flags: new Set([flag]),
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false },
    } as unknown as HifiFrameContext;

    // Gen 1 triggers specialized warmup (pending === 1).
    specWave = 1;
    pass.encode(ctx);
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    expect(gen1Calls).toBeGreaterThan(0);

    // Device lost / destroy() -> init() starts Gen 2 while Gen 1 promise is still in flight.
    pass.destroy();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    await pass.init(device, debugRing());
    specWave = 2;
    pass.encode(ctx);
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    expect(gen2Calls).toBeGreaterThan(0);

    let gen2Done = false;
    const waitGen2 = pass.waitForPendingPipelines().then(() => {
      gen2Done = true;
    });

    // Settling the stale Gen 1 warmup MUST NOT decrement Gen 2's pending count or wake waitGen2!
    releaseGen1();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(pass.pendingSpecializedPipelineCount).toBe(1);
    expect(gen2Done).toBe(false);

    // Settling Gen 2 completes the waiter cleanly.
    releaseGen2();
    await waitGen2;
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(gen2Done).toBe(true);
    pass.destroy();
  });
});
