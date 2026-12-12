import type { FrameContext, RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { NEAR_M } from '../frame/camera.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  computeSkyRainbowStrength,
  createSkyRainbowPackScratch,
  packSkyRainbowUniformsInto,
  SKY_RAINBOW_FLAG,
  SKY_RAINBOW_MAX_HDR_CAP,
  SKY_RAINBOW_MAX_SUN_ELEV_RAD,
  SKY_RAINBOW_MIN_FOREGROUND_DIST_M,
  SKY_RAINBOW_PASS_ORDER,
  SKY_RAINBOW_UNIFORM_FLOATS,
  type SkyRainbowSkipReason,
  wrapSkyRainbowAbsS,
} from './model.ts';
import createSkyRainbowPass, {
  buildSkyRainbowShaderWgsl,
  flag,
  SKY_RAINBOW_SHADER_F16_WGSL,
  SKY_RAINBOW_SHADER_WGSL,
  SkyRainbowPass,
} from './pass.ts';

function makeView(overrides: Partial<FrameContext['view']> = {}): FrameContext['view'] {
  return {
    tick: 1,
    tickTimeMs: 16.6,
    timeS: 12.5,
    ts0: 0,
    s: 1200,
    u: 0,
    h: 120,
    prevTs0: 0,
    prevS: 1200,
    prevU: 0,
    prevH: 120,
    yaw: 0,
    pitch: 0.45,
    fovRad: (60 * Math.PI) / 180,
    lookConsumedX: 0,
    lookConsumedY: 0,
    mode: 1,
    ...overrides,
  };
}

function makeMockDevice(hasF16 = true) {
  const writeBuffer = vi.fn();
  const createBindGroup = vi.fn(() => ({ label: 'bg' }) as unknown as GPUBindGroup);
  const createShaderModule = vi.fn(
    ({ code }: { code: string }) => ({ code }) as unknown as GPUShaderModule,
  );
  const createRenderPipelineAsync = vi.fn(async (desc: GPURenderPipelineDescriptor) => ({
    label: desc.label,
    depthStencil: desc.depthStencil,
  }));
  const destroyBuf = vi.fn();
  const createBuffer = vi.fn(() => ({ destroy: destroyBuf }) as unknown as GPUBuffer);
  const device = {
    features: { has: (feat: string) => hasF16 && feat === 'shader-f16' },
    createShaderModule,
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipelineAsync,
    createBuffer,
    createBindGroup,
    queue: { writeBuffer },
  } as unknown as GPUDevice;
  return {
    device,
    writeBuffer,
    createBindGroup,
    createShaderModule,
    createRenderPipelineAsync,
    destroyBuf,
    createBindGroupLayout: device.createBindGroupLayout as ReturnType<typeof vi.fn>,
  };
}

function makeFrameCtx(
  view: FrameContext['view'],
  opts: {
    width?: number;
    height?: number;
    internalWidth?: number;
    internalHeight?: number;
    timeS?: number;
    sharedMode?: 'none' | 'depthless' | 'readonly-depth' | 'writable-depth';
  } = {},
) {
  const draw = vi.fn();
  const setPipeline = vi.fn();
  const setBindGroup = vi.fn();
  const end = vi.fn();
  const beginRenderPass = vi.fn(() => ({
    setPipeline,
    setBindGroup,
    draw,
    end,
  }));

  const sharedDraw = vi.fn();
  const sharedSetPipeline = vi.fn();
  const sharedSetBindGroup = vi.fn();
  const sharedSetViewport = vi.fn();
  const sharedSetScissorRect = vi.fn();

  const ctx = {
    view,
    width: opts.width ?? 1920,
    height: opts.height ?? 1080,
    timeS: opts.timeS ?? 12.5,
    dtS: 1 / 60,
    quality: 'high',
    colorView: { id: 'color' } as unknown as GPUTextureView,
    depthView: { id: 'depth' } as unknown as GPUTextureView,
    encoder: { beginRenderPass } as unknown as GPUCommandEncoder,
    frameUniforms: {} as GPUBuffer,
  } as unknown as HifiFrameContext;

  if (opts.internalWidth !== undefined || opts.internalHeight !== undefined) {
    (ctx as { targets?: unknown }).targets = {
      internalWidth: opts.internalWidth,
      internalHeight: opts.internalHeight,
    };
  }

  const mode = opts.sharedMode ?? 'none';
  if (mode !== 'none') {
    (ctx as { sharedColorPass?: unknown }).sharedColorPass = {
      encoder: {
        setPipeline: sharedSetPipeline,
        setBindGroup: sharedSetBindGroup,
        setViewport: sharedSetViewport,
        setScissorRect: sharedSetScissorRect,
        draw: sharedDraw,
      },
      hasDepth: mode === 'writable-depth',
      hasReadOnlyDepth: mode === 'readonly-depth',
    };
  }

  return {
    ctx,
    draw,
    beginRenderPass,
    sharedDraw,
    sharedSetPipeline,
    sharedSetViewport,
    sharedSetScissorRect,
  };
}

describe('SkyRainbowPass (?flags=sky-rainbow)', () => {
  it('exports auto-discovery flag, unused order 351, and shader invariants', () => {
    expect(flag).toBe(SKY_RAINBOW_FLAG);
    expect(SKY_RAINBOW_PASS_ORDER).toBe(351);
    const pass = createSkyRainbowPass();
    expect(pass.name).toBe('sky-rainbow');
    expect(pass.order).toBe(351);

    const f32Wgsl = buildSkyRainbowShaderWgsl(false);
    const f16Wgsl = buildSkyRainbowShaderWgsl(true);
    expect(SKY_RAINBOW_SHADER_WGSL).toBe(f32Wgsl);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f32Wgsl).not.toContain('enable f16;');
    // Zero pow() calls and zero screen-space derivatives anywhere in shader source.
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
  });

  it('computes physical rainbow strength and enforces airless/wrecked/night/high-sun skips', () => {
    const ring = debugRing();
    expect(computeSkyRainbowStrength(ring, 1, 0.28)).toBeGreaterThan(0.5);
    expect(computeSkyRainbowStrength(ring, 1, 0.005)).toBe(0);
    expect(computeSkyRainbowStrength(ring, 1, SKY_RAINBOW_MAX_SUN_ELEV_RAD + 0.01)).toBe(0);
    expect(computeSkyRainbowStrength(ring, 0.05, 0.25)).toBe(0);

    const airless: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } };
    expect(computeSkyRainbowStrength(airless, 1, 0.25)).toBe(0);

    const wrecked: RingSpec = { ...ring, condition: 'wrecked' };
    expect(computeSkyRainbowStrength(wrecked, 1, 0.25)).toBe(0);
  });

  it('packs left-handed Arcward camera basis, analytical frustum cull, and reducedMotion freeze', () => {
    const ring = debugRing();
    const out = new Float32Array(SKY_RAINBOW_UNIFORM_FLOATS);
    const scratch = createSkyRainbowPackScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as SkyRainbowSkipReason,
      strength: 0,
      sunElevRad: 0,
      dotAntiSun: 0,
    };

    // Sun behind camera (-s, elevation 15 deg), camera facing +s (yaw = 0, pitch = 27 deg).
    const sunElev = (15 * Math.PI) / 180;
    const sunBehind: readonly [number, number, number] = [-Math.cos(sunElev), 0, Math.sin(sunElev)];
    const ok = packSkyRainbowUniformsInto(
      out,
      ring,
      makeView({ yaw: 0, pitch: (27 * Math.PI) / 180 }),
      1920,
      1080,
      42.5,
      false,
      scratch,
      { sunDir: sunBehind, sunVisible: 1 },
      res,
      false,
    );
    expect(ok.skip).toBe(false);
    expect(ok.reason).toBe('ok');
    expect(ok.strength).toBeGreaterThan(0.5);
    // Exact left-handed Arcward basis at yaw = 0: camRight = (-sin 0, cos 0, 0) = (0, 1, 0).
    expect(out[4]).toBeCloseTo(0, 6);
    expect(out[5]).toBeCloseTo(1, 6);
    expect(out[6]).toBeCloseTo(0, 6);
    expect(out[11]).toBeCloseTo(42.5, 4);
    expect(out[19]).toBeCloseTo(SKY_RAINBOW_MAX_HDR_CAP, 5);
    expect(out[20]).toBeCloseTo(NEAR_M, 6);
    expect(out[21]).toBeCloseTo(SKY_RAINBOW_MIN_FOREGROUND_DIST_M, 5);
    expect(out[23]).toBe(1);

    // reducedMotion strictly freezes animTimeS = 0 and motionScale = 0 across arbitrary time.
    const frozen = packSkyRainbowUniformsInto(
      out,
      ring,
      makeView({ yaw: 0, pitch: (27 * Math.PI) / 180 }),
      1920,
      1080,
      987.6,
      true,
      scratch,
      { sunDir: sunBehind, sunVisible: 1 },
      res,
      false,
    );
    expect(frozen.skip).toBe(false);
    expect(out[11]).toBe(0);
    expect(out[23]).toBe(0);

    // Looking directly toward the sun (yaw = PI) fast-skips with away-from-antisolar.
    const away = packSkyRainbowUniformsInto(
      out,
      ring,
      makeView({ yaw: Math.PI, pitch: 0.2 }),
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: sunBehind, sunVisible: 1 },
      res,
      false,
    );
    expect(away.skip).toBe(true);
    expect(away.reason).toBe('away-from-antisolar');

    // High-noon sun (> 42.4 deg / > 0.74 rad) fast-skips with high-sun.
    const highSun = packSkyRainbowUniformsInto(
      out,
      ring,
      makeView({ yaw: 0, pitch: 0.2 }),
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: [-Math.cos(0.85), 0, Math.sin(0.85)], sunVisible: 1 },
      res,
      false,
    );
    expect(highSun.skip).toBe(true);
    expect(highSun.reason).toBe('high-sun');

    // Night (sunElev <= 0.01 rad or sunVisible <= 0.12) fast-skips with night.
    const night = packSkyRainbowUniformsInto(
      out,
      ring,
      makeView({ yaw: 0, pitch: 0.2 }),
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: [-1, 0, -0.05], sunVisible: 0 },
      res,
      false,
    );
    expect(night.skip).toBe(true);
    expect(night.reason).toBe('night');
  });

  it('coalesces into depthless and readOnlyDepth sharedColorPass with dynres viewport and avoids writable depth', async () => {
    const ring = debugRing();
    const { device, writeBuffer, createShaderModule } = makeMockDevice(true);
    const pass = new SkyRainbowPass();
    await pass.init(device, ring);
    expect(createShaderModule).not.toHaveBeenCalled();
    await pass.warmupGpu();
    expect(pass.usedF16).toBe(true);
    expect(createShaderModule.mock.calls[0]?.[0]?.code).toContain('enable f16;');

    const sunElev = (16 * Math.PI) / 180;
    pass.setDebugOverride({
      sunDir: [-Math.cos(sunElev), 0, Math.sin(sunElev)],
      sunVisible: 1,
    });

    // 1. Coalesced readOnlyDepth with HiFi-TAA internal 1280x720 target inside 1920x1080 canvas.
    const ro = makeFrameCtx(makeView({ yaw: 0, pitch: 0.45 }), {
      width: 1920,
      height: 1080,
      internalWidth: 1280,
      internalHeight: 720,
      sharedMode: 'readonly-depth',
    });
    pass.encode(ro.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastSkipReason).toBe('ok');
    expect(ro.sharedDraw).toHaveBeenCalledWith(288);
    expect(ro.sharedSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(ro.sharedSetScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(ro.beginRenderPass).not.toHaveBeenCalled();

    // 2. Writable-depth sharedColorPass must NOT coalesce (cannot sample writable depth).
    const wr = makeFrameCtx(makeView({ yaw: 0, pitch: 0.45 }), {
      sharedMode: 'writable-depth',
    });
    pass.encode(wr.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(wr.sharedDraw).not.toHaveBeenCalled();
    expect(wr.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(wr.draw).toHaveBeenCalledWith(288);

    // 3. Inactive fast-skip executes 0 writes and 0 draws.
    writeBuffer.mockClear();
    pass.setActive(false);
    const off = makeFrameCtx(makeView({ yaw: 0, pitch: 0.45 }), { sharedMode: 'depthless' });
    pass.encode(off.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(writeBuffer).not.toHaveBeenCalled();
    expect(off.sharedDraw).not.toHaveBeenCalled();

    pass.destroy();
    expect(pass.usedF16).toBe(false);
  });

  it('uses 48-quad annular ring HW depth pipeline, falls back to f32, honors 5-arg viewports, and skips writeBuffer without pass capability', async () => {
    const f32Wgsl = buildSkyRainbowShaderWgsl(false);
    expect(f32Wgsl).toContain('override SR_HW_DEPTH: bool = false;');
    expect(f32Wgsl).toContain('SR_RING_SEGS');
    expect(f32Wgsl).toContain('SR_DARK_HI_COS');
    expect(f32Wgsl).toContain('exp2(SR_NEG_HALF_LOG2E * d * d)');
    // Angular & horizon early-outs must run BEFORE textureLoad(depthTex) in fs().
    const fsBody = f32Wgsl.slice(f32Wgsl.indexOf('fn fs('));
    expect(fsBody.indexOf('SR_OUTER_COS_MIN')).toBeLessThan(fsBody.indexOf('textureLoad(depthTex'));

    const ring = debugRing();
    const sunElev = (16 * Math.PI) / 180;
    const sunOverride = {
      sunDir: [-Math.cos(sunElev), 0, Math.sin(sunElev)] as readonly [number, number, number],
      sunVisible: 1,
    };

    // 1. Adapter without shader-f16 falls back cleanly to pure-f32 and wires SR_HW_DEPTH + VERTEX|FRAGMENT visibility.
    const {
      device: f32Dev,
      writeBuffer,
      createShaderModule,
      createRenderPipelineAsync,
      createBindGroupLayout,
    } = makeMockDevice(false);
    const pass = new SkyRainbowPass();
    await pass.init(f32Dev, ring);
    await pass.warmupGpu();
    expect(pass.usedF16).toBe(false);
    expect(createShaderModule.mock.calls[0]?.[0]?.code).toBe(SKY_RAINBOW_SHADER_WGSL);
    const bglEntries = createBindGroupLayout.mock.calls[0]?.[0]?.entries as Array<{
      binding: number;
      visibility: number;
    }>;
    expect(bglEntries[1]?.visibility).toBe(0x3);
    expect(createRenderPipelineAsync).toHaveBeenCalledTimes(2);
    const roPipeDesc = createRenderPipelineAsync.mock.calls[1]?.[0];
    expect(roPipeDesc?.vertex?.constants).toEqual({ SR_HW_DEPTH: 1 });
    expect(roPipeDesc?.depthStencil).toEqual({
      format: 'depth32float',
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });

    // 2. Standalone encode attaches read-only depthStencilAttachment and applies 5-arg dynres viewport (partial internalHeight=0 -> ctx.height).
    pass.setDebugOverride(sunOverride);
    const rpSetPipeline = vi.fn();
    const rpSetViewport = vi.fn();
    const rpSetScissorRect = vi.fn();
    const rpDraw = vi.fn();
    const rpEnd = vi.fn();
    let seenDepthView: unknown;
    let seenDepthReadOnly: unknown;
    let lastPassDesc: GPURenderPassDescriptor | undefined;
    const standaloneBegin = vi.fn((desc: GPURenderPassDescriptor) => {
      lastPassDesc = desc;
      seenDepthView = desc.depthStencilAttachment?.view;
      seenDepthReadOnly = desc.depthStencilAttachment?.depthReadOnly;
      return {
        setPipeline: rpSetPipeline,
        setBindGroup: vi.fn(),
        setViewport: rpSetViewport,
        setScissorRect: rpSetScissorRect,
        draw: rpDraw,
        end: rpEnd,
      };
    });
    const depthView = { id: 'ro-depth' } as unknown as GPUTextureView;
    const colorView = { id: 'col' } as unknown as GPUTextureView;
    const stCtx = {
      view: makeView({ yaw: 0, pitch: 0.45 }),
      width: 1920,
      height: 1080,
      timeS: 12.5,
      dtS: 1 / 60,
      quality: 'high',
      colorView,
      depthView,
      encoder: { beginRenderPass: standaloneBegin } as unknown as GPUCommandEncoder,
      frameUniforms: {} as GPUBuffer,
      targets: {
        internalWidth: 960,
        internalHeight: 0,
      } as unknown as HifiFrameContext['targets'],
    } as unknown as HifiFrameContext;
    pass.encode(stCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(seenDepthView).toBe(depthView);
    expect(seenDepthReadOnly).toBe(true);
    expect(lastPassDesc?.depthStencilAttachment?.view).toBeUndefined();
    expect(rpSetPipeline).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'sky-rainbow (ro-depth)' }),
    );
    expect(rpSetViewport).toHaveBeenCalledWith(0, 0, 960, 1080, 0, 1);
    expect(rpSetScissorRect).toHaveBeenCalledWith(0, 0, 960, 1080);
    expect(rpDraw).toHaveBeenCalledWith(288);
    expect(rpEnd).toHaveBeenCalledTimes(1);

    // 3. Missing beginRenderPass on non-coalesced path skips before writeBuffer.
    writeBuffer.mockClear();
    pass.encode({
      ...stCtx,
      encoder: {} as unknown as GPUCommandEncoder,
    });
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
  });

  it('hardens Metal 3 WGSL HDR clamp, overflow-safe wrapSkyRainbowAbsS, f16 fallback, coalesced missing-targets, negative timeS & 0-byte upload dedup', async () => {
    expect(SKY_RAINBOW_SHADER_F16_WGSL).toBe(buildSkyRainbowShaderWgsl(true));
    for (const src of [SKY_RAINBOW_SHADER_WGSL, SKY_RAINBOW_SHADER_F16_WGSL]) {
      expect(src).toContain('clampSkyRainbowHdr');
      expect(src).toContain('srSafeF16Vec3');
      expect(src).not.toMatch(/\bnormalize\s*\(/);
      expect(src).not.toMatch(/\bpow\s*\(/);
    }

    const C = 20_480;
    const hugeTs0 = 5 * 2 ** 1018;
    const wrappedHuge = wrapSkyRainbowAbsS(hugeTs0, 44.5, C);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(C);
    expect(Object.is(wrapSkyRainbowAbsS(0, -0, C), 0)).toBe(true);

    const ring = debugRing();
    expect(
      computeSkyRainbowStrength(
        { ...ring, condition: '  WRECKED  ' as unknown as RingSpec['condition'] },
        1,
        0.25,
      ),
    ).toBe(0);

    // Negative timeS wraps cleanly via floorMod(..., 3600) into [0, 3600)
    const out = new Float32Array(SKY_RAINBOW_UNIFORM_FLOATS);
    const scratch = createSkyRainbowPackScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as SkyRainbowSkipReason,
      strength: 0,
      sunElevRad: 0,
      dotAntiSun: 0,
    };
    const sunElev = (16 * Math.PI) / 180;
    const sunDir: readonly [number, number, number] = [-Math.cos(sunElev), 0, Math.sin(sunElev)];
    packSkyRainbowUniformsInto(
      out,
      ring,
      makeView({ ts0: hugeTs0, yaw: 0, pitch: 0.45 }),
      1920,
      1080,
      -15.25,
      false,
      scratch,
      { sunDir, sunVisible: 1 },
      res,
      false,
    );
    expect(res.skip).toBe(false);
    expect(out[11]).toBeCloseTo(3584.75, 2);

    // shader-f16 -> f32 compile fallback + coalesced draw without colorView/encoder + 0-byte dedup
    const { device, writeBuffer } = makeMockDevice(true);
    let attempts = 0;
    const fallbackDevice = {
      ...device,
      createRenderPipelineAsync: vi.fn(async (desc: GPURenderPipelineDescriptor) => {
        attempts++;
        if (attempts === 1) throw new Error('simulated f16 compile error');
        return { label: desc.label, depthStencil: desc.depthStencil };
      }),
    } as unknown as GPUDevice;

    const pass = new SkyRainbowPass();
    await pass.init(fallbackDevice, ring);
    await pass.warmupGpu();
    expect(pass.usedF16).toBe(false);
    expect(pass.usingF16).toBe(false);
    pass.setDebugOverride({ sunDir, sunVisible: 1 });
    pass.setReducedMotion(true);

    const ro = makeFrameCtx(makeView({ ts0: hugeTs0, yaw: 0, pitch: 0.45 }), {
      sharedMode: 'readonly-depth',
      timeS: 10,
    });
    ro.ctx.colorView = undefined as unknown as GPUTextureView;
    ro.ctx.encoder = undefined as unknown as GPUCommandEncoder;
    pass.encode(ro.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(96);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    // Steady reducedMotion frame -> exact 0 uploaded bytes
    pass.encode({ ...ro.ctx, timeS: 99 });
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    pass.destroy();
  });
});
