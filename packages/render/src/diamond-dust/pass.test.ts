import type { FrameContext, RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createDiamondDustPass, {
  buildDiamondDustShaderWgsl,
  DIAMOND_DUST_PASS_ORDER,
  DIAMOND_DUST_SHADER_F16_WGSL,
  DIAMOND_DUST_SHADER_WGSL,
  DiamondDustPass,
  flag,
} from './pass.ts';
import {
  computeDiamondDustSnowlineM,
  createDiamondDustScratch,
  DIAMOND_DUST_FLAG,
  DIAMOND_DUST_MAX_AGL_M,
  DIAMOND_DUST_MAX_HDR_CAP,
  DIAMOND_DUST_UNIFORM_BYTES,
  type DiamondDustHeightSampler,
  type DiamondDustSkipReason,
  isDiamondDustInOneillWindow,
  packDiamondDustInto,
  wrapDiamondDustAbsS,
} from './placement.ts';

function makeView(overrides: Partial<FrameContext['view']> = {}): FrameContext['view'] {
  return {
    tick: 1,
    tickTimeMs: 16.6,
    timeS: 12.0,
    ts0: 0,
    s: 1200,
    u: 0,
    h: 432,
    prevTs0: 0,
    prevS: 1200,
    prevU: 0,
    prevH: 432,
    yaw: 0,
    pitch: 0.05,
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
    createShaderModule,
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
    sharedMode?: 'none' | 'depthless' | 'has-depth' | 'readonly-depth';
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
    timeS: opts.timeS ?? 12.0,
    dtS: 1 / 60,
    quality: 'high',
    colorView: { id: 'color' } as unknown as GPUTextureView,
    depthView: { id: 'depth' } as unknown as GPUTextureView,
    encoder: { beginRenderPass } as unknown as GPUCommandEncoder,
    frameUniforms: { id: 'frameUniforms' } as unknown as GPUBuffer,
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
      hasDepth: mode === 'has-depth',
      hasReadOnlyDepth: mode === 'readonly-depth',
    };
  }

  return {
    ctx,
    draw,
    beginRenderPass,
    sharedDraw,
    sharedSetViewport,
    sharedSetScissorRect,
  };
}

describe('DiamondDustPass (?flags=diamond-dust)', () => {
  it('exports auto-discovery flag, unused order 401, and shader invariants', () => {
    expect(flag).toBe(DIAMOND_DUST_FLAG);
    expect(DIAMOND_DUST_PASS_ORDER).toBe(401);
    const pass = createDiamondDustPass();
    expect(pass.name).toBe('diamond-dust');
    expect(pass.order).toBe(401);

    const f32Wgsl = buildDiamondDustShaderWgsl(false);
    const f16Wgsl = buildDiamondDustShaderWgsl(true);
    expect(DIAMOND_DUST_SHADER_WGSL).toBe(f32Wgsl);
    expect(DIAMOND_DUST_SHADER_F16_WGSL).toBe(f16Wgsl);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('cylinderCamRelPos(');
    expect(f32Wgsl).toContain('clampDiamondDustHdr(');
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
    expect(f32Wgsl).not.toMatch(/\bdiscard\s*;/);
  });

  it('adapts snowline to star luminosity, enforces warm-air/high-altitude/night/vacuum/wrecked/Option B skips, and caches warm frames', () => {
    const ring = debugRing();
    const coolRing: RingSpec = { ...ring, star: { ...ring.star, luminositySun: 0.45 } };
    const hotRing: RingSpec = { ...ring, star: { ...ring.star, luminositySun: 1.9 } };
    expect(computeDiamondDustSnowlineM(coolRing)).toBeLessThan(computeDiamondDustSnowlineM(ring));
    expect(computeDiamondDustSnowlineM(ring)).toBeLessThan(computeDiamondDustSnowlineM(hotRing));

    const scratch = createDiamondDustScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as DiamondDustSkipReason,
      crystalCount: 0,
      strength: 0,
      snowlineM: 0,
      cacheHit: false,
      probes: 0,
    };
    const alpineSampler: DiamondDustHeightSampler = () => 420;
    const warmLowland: DiamondDustHeightSampler = () => 40;
    const daySun = { sunDir: [0.5, 0.2, 0.84] as const, sunVisible: 1 };

    // 1. Frigid alpine snowfield active; 2nd frame in same cell hits warm cache with 0 probes.
    const r1 = packDiamondDustInto(
      scratch,
      ring,
      makeView(),
      12.0,
      false,
      alpineSampler,
      daySun,
      res,
      false,
    );
    expect(r1.skip).toBe(false);
    expect(r1.reason).toBe('ok');
    expect(r1.crystalCount).toBeGreaterThan(80);
    expect(r1.cacheHit).toBe(false);
    expect(r1.probes).toBeGreaterThan(0);
    expect(scratch.uniforms[2]).toBeCloseTo(DIAMOND_DUST_MAX_HDR_CAP, 5);
    expect(scratch.uniforms[3]).toBe(1);
    // Exact left-handed Arcward camRight at yaw = 0: (0, 1, 0).
    expect(scratch.uniforms[4]).toBeCloseTo(0, 6);
    expect(scratch.uniforms[5]).toBeCloseTo(1, 6);
    expect(scratch.uniforms[6]).toBeCloseTo(0, 6);

    const r2 = packDiamondDustInto(
      scratch,
      ring,
      makeView({ s: 1204 }),
      14.0,
      false,
      alpineSampler,
      daySun,
      res,
      false,
    );
    expect(r2.skip).toBe(false);
    expect(r2.cacheHit).toBe(true);
    expect(r2.probes).toBe(0);

    // 2. reducedMotion strictly freezes animTimeS = 0 & motionScale = 0.
    const rRm = packDiamondDustInto(
      scratch,
      ring,
      makeView({ s: 1204 }),
      999.0,
      true,
      alpineSampler,
      daySun,
      res,
      false,
    );
    expect(rRm.skip).toBe(false);
    expect(scratch.uniforms[0]).toBe(0);
    expect(scratch.uniforms[3]).toBe(0);

    // 3. Warm lowland below snowline -> warm-air skip; high altitude (> 180 m AGL) -> high-altitude skip.
    expect(
      packDiamondDustInto(
        scratch,
        ring,
        makeView({ h: 55 }),
        12.0,
        false,
        warmLowland,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('warm-air');
    expect(
      packDiamondDustInto(
        scratch,
        ring,
        makeView({ h: 420 + DIAMOND_DUST_MAX_AGL_M + 20 }),
        12.0,
        false,
        alpineSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('high-altitude');

    // 4. Night, vacuum, wrecked fast-skips.
    expect(
      packDiamondDustInto(
        scratch,
        ring,
        makeView(),
        12.0,
        false,
        alpineSampler,
        { sunDir: [0.999, 0, 0.01], sunVisible: 1 },
        res,
        false,
      ).reason,
    ).toBe('night');
    expect(
      packDiamondDustInto(
        scratch,
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        makeView(),
        12.0,
        false,
        alpineSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('vacuum');
    expect(
      packDiamondDustInto(
        scratch,
        { ...ring, condition: 'wrecked' },
        makeView(),
        12.0,
        false,
        alpineSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('wrecked');

    // 5. O'Neill Option B (bands = 6): Land Strip 0 active, Window Strip 0 excluded.
    const oneillBanded: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20480,
      widthM: 8000,
    };
    const landCenterS = oneillBanded.circumferenceM / 12; // ~1706.7 m
    const windowCenterS = (3 * oneillBanded.circumferenceM) / 12; // ~5120 m
    expect(isDiamondDustInOneillWindow(oneillBanded, landCenterS)).toBe(false);
    expect(isDiamondDustInOneillWindow(oneillBanded, windowCenterS)).toBe(true);

    const onWin = packDiamondDustInto(
      scratch,
      oneillBanded,
      makeView({ s: windowCenterS }),
      12.0,
      false,
      alpineSampler,
      daySun,
      res,
      false,
    );
    expect(onWin.skip).toBe(true);
    expect(onWin.reason).toBe('warm-air');

    const onLand = packDiamondDustInto(
      scratch,
      oneillBanded,
      makeView({ s: landCenterS }),
      12.0,
      false,
      alpineSampler,
      daySun,
      res,
      false,
    );
    expect(onLand.skip).toBe(false);
    expect(onLand.crystalCount).toBeGreaterThan(80);
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA internal viewport and falls back cleanly when depthless', async () => {
    const ring = debugRing();
    const { device, writeBuffer, createShaderModule } = makeMockDevice(true);
    const pass = new DiamondDustPass({ heightSampler: () => 420 });
    await pass.init(device, ring);
    // Lazy boot: init() compiles 0 GPU resources until warmupGpu() or first active encode().
    expect(createShaderModule).not.toHaveBeenCalled();
    await pass.warmupGpu();
    expect(pass.usedF16).toBe(true);
    expect(createShaderModule.mock.calls[0]?.[0]?.code).toContain('enable f16;');

    pass.setDebugOverride({ sunDir: [0.4, 0.2, 0.89], sunVisible: 1 });

    // 1. Coalesced into depth-attached sharedColorPass with 1280x720 internal target.
    const co = makeFrameCtx(makeView(), {
      width: 1920,
      height: 1080,
      internalWidth: 1280,
      internalHeight: 720,
      sharedMode: 'has-depth',
    });
    pass.encode(co.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastCrystalCount).toBeGreaterThan(80);
    expect(co.sharedDraw).toHaveBeenCalledWith(6, pass.lastCrystalCount);
    expect(co.sharedSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(co.sharedSetScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(co.beginRenderPass).not.toHaveBeenCalled();

    // 2. Depthless sharedColorPass falls back to standalone depthReadOnly render pass.
    const dl = makeFrameCtx(makeView(), { sharedMode: 'depthless' });
    pass.encode(dl.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(dl.sharedDraw).not.toHaveBeenCalled();
    expect(dl.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(dl.draw).toHaveBeenCalledWith(6, pass.lastCrystalCount);

    // 3. Inactive fast-skip executes 0 writes and 0 draws.
    writeBuffer.mockClear();
    pass.setActive(false);
    const off = makeFrameCtx(makeView(), { sharedMode: 'has-depth' });
    pass.encode(off.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
    expect(pass.usedF16).toBe(false);
  });

  it('falls back to sync createRenderPipeline, applies 5-arg viewport fallback, coalesces without standalone views, and guards missing beginRenderPass', async () => {
    const ring = debugRing();
    const alpineSampler: DiamondDustHeightSampler = () => 420;
    const writeBuffer = vi.fn();
    const createRenderPipeline = vi.fn(() => ({ label: 'sync-dd' }));
    const syncDevice = {
      features: { has: () => false },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline,
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = new DiamondDustPass({ heightSampler: alpineSampler });
    pass.setDebugOverride({ sunDir: [0.5, 0.2, 0.84], sunVisible: 1 });
    await pass.init(syncDevice, ring);
    expect(createRenderPipeline).toHaveBeenCalledTimes(0);
    await pass.warmupGpu();
    expect(createRenderPipeline).toHaveBeenCalledTimes(1);
    expect(pass.usedF16).toBe(false);

    // 1. Standalone falls back to ctx.width/height when internal extents are invalid.
    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const draw = vi.fn();
    pass.encode({
      view: makeView(),
      width: 1920,
      height: 1080,
      timeS: 12.0,
      dtS: 1 / 60,
      quality: 'high',
      targets: { internalWidth: Number.NaN, internalHeight: 0 },
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {
        beginRenderPass: () => ({
          setViewport,
          setScissorRect,
          setPipeline: () => {},
          setBindGroup: () => {},
          draw,
          end: () => {},
        }),
      },
      frameUniforms: {} as GPUBuffer,
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 1920, 1080, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 1920, 1080);

    // 2. Coalesced sharedColorPass succeeds without standalone colorView/depthView/encoder.
    writeBuffer.mockClear();
    const sharedViewport = vi.fn();
    const sharedDraw = vi.fn();
    pass.encode({
      view: makeView(),
      width: 1280,
      height: 720,
      timeS: 12.5,
      dtS: 1 / 60,
      quality: 'high',
      targets: { internalWidth: 640, internalHeight: 360 },
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: sharedViewport,
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: sharedDraw,
        },
      },
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(sharedViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    // Unchanged crystal instances are deduplicated — only the 64 B uniform buffer uploads when timeS advances.
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(pass.lastUploadedBytes).toBe(DIAMOND_DUST_UNIFORM_BYTES);

    // Steady reducedMotion frames deduplicate BOTH uniform & instance uploads to exact 0 B!
    pass.setReducedMotion(true);
    writeBuffer.mockClear();
    pass.encode({
      view: makeView(),
      width: 1280,
      height: 720,
      timeS: 20.0,
      dtS: 1 / 60,
      quality: 'high',
      targets: { internalWidth: 640, internalHeight: 360 },
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: sharedViewport,
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: sharedDraw,
        },
      },
    } as unknown as FrameContext);
    expect(pass.lastUploadedBytes).toBe(DIAMOND_DUST_UNIFORM_BYTES);
    writeBuffer.mockClear();
    pass.encode({
      view: makeView(),
      width: 1280,
      height: 720,
      timeS: 90.0,
      dtS: 1 / 60,
      quality: 'high',
      targets: { internalWidth: 640, internalHeight: 360 },
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: sharedViewport,
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: sharedDraw,
        },
      },
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();
    pass.setReducedMotion(false);

    // 3. Missing beginRenderPass skips cleanly before writeBuffer.
    writeBuffer.mockClear();
    pass.encode({
      view: makeView(),
      width: 1280,
      height: 720,
      timeS: 13.0,
      dtS: 1 / 60,
      quality: 'high',
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {},
      frameUniforms: {} as GPUBuffer,
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
  });

  it('handles extreme ts0 overflow, negative timeS wrapping, trimmed mixed-case wrecked, and f16->f32 compile fallback', async () => {
    const ring = debugRing();
    const wrapped = wrapDiamondDustAbsS({ ts0: 1e305, s: 88.5 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);

    const scratch = createDiamondDustScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as DiamondDustSkipReason,
      crystalCount: 0,
      strength: 0,
      snowlineM: 0,
      cacheHit: false,
      probes: 0,
    };
    const alpineSampler: DiamondDustHeightSampler = () => 420;
    const daySun = { sunDir: [0.5, 0.2, 0.84] as const, sunVisible: 1 };

    const extreme = packDiamondDustInto(
      scratch,
      ring,
      makeView({ ts0: 1e305, s: 88.5 }),
      -42.5,
      false,
      alpineSampler,
      daySun,
      res,
      false,
    );
    expect(extreme.skip).toBe(false);
    expect(extreme.crystalCount).toBeGreaterThan(0);
    expect(scratch.uniforms[0]).toBeGreaterThanOrEqual(0);
    expect(scratch.uniforms[0]).toBeLessThan(3600);

    const wreckedMixed = { ...ring, condition: ' WRECKED ' } as unknown as RingSpec;
    expect(
      packDiamondDustInto(
        scratch,
        wreckedMixed,
        makeView(),
        12,
        false,
        alpineSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('wrecked');

    let attempts = 0;
    const f16FailDevice = {
      features: { has: (feat: string) => feat === 'shader-f16' },
      createShaderModule: ({ code }: { code: string }) => ({ code }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: { vertex: { module: { code: string } } }) => {
        attempts++;
        if (desc.vertex.module.code.includes('enable f16;')) {
          throw new Error('simulated f16 compile rejection');
        }
        return { label: 'f32-fallback' };
      },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const pass = new DiamondDustPass({ heightSampler: alpineSampler });
    await pass.init(f16FailDevice, ring);
    expect(attempts).toBe(0);
    await pass.warmupGpu();
    expect(attempts).toBe(2);
    expect(pass.usedF16).toBe(false);

    // Warm/arid/atoll/volcanic biomes fast-skip with 0 writes/draws before light/terrain probes.
    for (const gen of [
      'desert-dunes-v1',
      'salt-flats-v1',
      'badlands-hoodoos-v1',
      'mesa-buttes-v1',
      'coral-atoll-v1',
      'volcanic-caldera-v1',
    ]) {
      const rWarmBiome = packDiamondDustInto(
        scratch,
        { ...ring, generator: gen },
        makeView(),
        12,
        false,
        alpineSampler,
        daySun,
        res,
        false,
      );
      expect(rWarmBiome.skip, gen).toBe(true);
      expect(rWarmBiome.reason, gen).toBe('warm-air');
      expect(rWarmBiome.probes, gen).toBe(0);
    }

    const qWrite = f16FailDevice.queue.writeBuffer as ReturnType<typeof vi.fn>;
    qWrite.mockClear();
    const { ctx } = makeFrameCtx(makeView(), { sharedMode: 'has-depth' });
    ctx.ring = { ...ring, generator: 'desert-dunes-v1' };
    pass.encode(ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('warm-air');
    expect(pass.lastUploadedBytes).toBe(0);
    expect(qWrite).not.toHaveBeenCalled();

    pass.destroy();
  });
});
