import type { FrameContext, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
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
  SKY_RAINBOW_VERTEX_COUNT,
  type SkyRainbowSkipReason,
} from './model.ts';
import createSkyRainbowPass, {
  buildSkyRainbowShaderWgsl,
  flag,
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
  const setViewport = vi.fn();
  const setScissorRect = vi.fn();
  const end = vi.fn();
  const beginRenderPass = vi.fn(() => ({
    setPipeline,
    setBindGroup,
    setViewport,
    setScissorRect,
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
      hasDepth: mode === 'writable-depth' || mode === 'readonly-depth',
      hasReadOnlyDepth: mode === 'readonly-depth',
    };
  }

  return {
    ctx,
    draw,
    setViewport,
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
    expect(SKY_RAINBOW_VERTEX_COUNT).toBe(50);
    const pass = createSkyRainbowPass();
    expect(pass.name).toBe('sky-rainbow');
    expect(pass.order).toBe(351);

    const f32Wgsl = buildSkyRainbowShaderWgsl(false);
    const f16Wgsl = buildSkyRainbowShaderWgsl(true);
    expect(SKY_RAINBOW_SHADER_WGSL).toBe(f32Wgsl);
    expect(f16Wgsl.startsWith('enable f16;')).toBe(true);
    expect(f32Wgsl).not.toContain('enable f16;');
    for (const src of [f32Wgsl, f16Wgsl]) {
      const codeOnly = src.replace(/\/\/[^\n]*/g, '');
      expect(codeOnly).toContain('SR_ANNULUS_SEGS');
      expect(codeOnly).toContain('SR_EARLY_Z');
      expect(codeOnly).toContain('exp2(');
      expect(codeOnly).not.toMatch(/\bpow\s*\(/);
      expect(codeOnly).not.toMatch(/\b(dpdx|dpdy|fwidth|workgroupBarrier|storageBarrier)\b/);
    }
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
    );
    expect(night.skip).toBe(true);
    expect(night.reason).toBe('night');
  });

  it('coalesces into depthless and readOnlyDepth sharedColorPass with dynres viewport and avoids writable depth', async () => {
    const ring = debugRing();
    const { device, writeBuffer, createShaderModule } = makeMockDevice(true);
    const pass = new SkyRainbowPass();
    await pass.init(device, ring);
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
    expect(ro.sharedDraw).toHaveBeenCalledWith(SKY_RAINBOW_VERTEX_COUNT);
    expect(ro.sharedSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(ro.sharedSetScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(ro.beginRenderPass).not.toHaveBeenCalled();

    // 2. Writable-depth sharedColorPass must NOT coalesce (cannot sample writable depth);
    //    standalone fallback attaches read-only depth & applies 5-arg viewport.
    const wr = makeFrameCtx(makeView({ yaw: 0, pitch: 0.45 }), {
      width: 1920,
      height: 1080,
      internalWidth: 1280,
      internalHeight: 720,
      sharedMode: 'writable-depth',
    });
    pass.encode(wr.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(wr.sharedDraw).not.toHaveBeenCalled();
    expect(wr.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(wr.setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(wr.draw).toHaveBeenCalledWith(SKY_RAINBOW_VERTEX_COUNT);

    // 3. Inactive fast-skip executes 0 writes and 0 draws.
    writeBuffer.mockClear();
    pass.setActive(false);
    const off = makeFrameCtx(makeView({ yaw: 0, pitch: 0.45 }), { sharedMode: 'depthless' });
    pass.encode(off.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(writeBuffer).not.toHaveBeenCalled();
    expect(off.sharedDraw).not.toHaveBeenCalled();

    // 4. Rule-9 CPU uniform packing budget (real budget <= 0.10 ms -> 10x CI cap = 2.0 ms for 64 frames).
    const packOut = new Float32Array(SKY_RAINBOW_UNIFORM_FLOATS);
    const packScratch = createSkyRainbowPackScratch();
    const packRes = {
      skip: true,
      reason: 'uninitialized' as SkyRainbowSkipReason,
      strength: 0,
      sunElevRad: 0,
      dotAntiSun: 0,
    };
    const packView = makeView({ yaw: 0, pitch: 0.45 });
    const packOverride = {
      sunDir: [-Math.cos(sunElev), 0, Math.sin(sunElev)] as const,
      sunVisible: 1,
    };
    const m = await measureBudget(() => {
      for (let i = 0; i < 64; i++) {
        packSkyRainbowUniformsInto(
          packOut,
          ring,
          packView,
          1920,
          1080,
          10 + i * 0.016,
          false,
          packScratch,
          packOverride,
          packRes,
        );
      }
    });
    console.log(
      `[sky-rainbow] CPU pack(64f): ms=${m.ms.toFixed(4)} normalised=${m.normalisedMs.toFixed(4)} (factor=${m.runnerFactor.toFixed(2)})`,
    );
    expect(m.normalisedMs).toBeLessThan(2.0);

    pass.destroy();
    expect(pass.usedF16).toBe(false);
  });
});
