import { type FrameContext, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createVolcanicEmbersPass, {
  buildVolcanicEmbersShaderWgsl,
  flag,
  VOLCANIC_EMBERS_PASS_ORDER,
  VOLCANIC_EMBERS_SHADER_F16_WGSL,
  VOLCANIC_EMBERS_SHADER_WGSL,
  VolcanicEmbersPass,
} from './pass.ts';
import {
  createVolcanicEmbersScratch,
  isEmberInOneillWindow,
  isNonVolcanicGenerator,
  packVolcanicEmbersInto,
  VOLCANIC_EMBERS_FLAG,
  VOLCANIC_EMBERS_MAX_AGL_M,
  VOLCANIC_EMBERS_MAX_HDR_CAP,
  type VolcanicEmbersHeightSampler,
  type VolcanicEmbersSkipReason,
  volcanicEmbersOneillBandPairCount,
  wrapVolcanicEmbersAbsS,
} from './placement.ts';

function makeView(overrides: Partial<FrameContext['view']> = {}): FrameContext['view'] {
  return {
    tick: 1,
    tickTimeMs: 16.6,
    timeS: 12.0,
    ts0: 0,
    s: 1200,
    u: 0,
    h: 220,
    prevTs0: 0,
    prevS: 1200,
    prevU: 0,
    prevH: 220,
    yaw: 0,
    pitch: 0.08,
    fovRad: (60 * Math.PI) / 180,
    lookConsumedX: 0,
    lookConsumedY: 0,
    mode: 1,
    ...overrides,
  };
}

/** Deterministic rocky caldera ridge terrain with crisp volcanic slopes. */
const calderaRidgeSampler: VolcanicEmbersHeightSampler = (_ring, ts0, sOff, uM) => {
  const ws = ts0 * TILE_BASE_M + sOff;
  return 185 + 65 * Math.sin(ws * 0.045) * Math.cos(uM * 0.045);
};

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

describe('VolcanicEmbersPass (?flags=volcanic-embers)', () => {
  it('exports auto-discovery flag, unused order 361, and shader invariants', () => {
    expect(flag).toBe(VOLCANIC_EMBERS_FLAG);
    expect(VOLCANIC_EMBERS_PASS_ORDER).toBe(361);
    const pass = createVolcanicEmbersPass();
    expect(pass.name).toBe('volcanic-embers');
    expect(pass.order).toBe(361);

    const f32Wgsl = buildVolcanicEmbersShaderWgsl(false);
    const f16Wgsl = buildVolcanicEmbersShaderWgsl(true);
    expect(VOLCANIC_EMBERS_SHADER_WGSL).toBe(f32Wgsl);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('cylinderCamRelPos(');
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
  });

  it('enforces generator density, glacial/atoll/flat/high-altitude/vacuum/wrecked/Option B even+odd skips, night glow boost, and warm cache', () => {
    const ring = debugRing();
    const calderaRing: RingSpec = { ...ring, generator: 'volcanic-caldera-v1' };
    const glacialRing: RingSpec = { ...ring, generator: 'glacial-icecap-v1' };
    const atollRing: RingSpec = { ...ring, generator: 'coral-atoll-v1' };

    expect(isNonVolcanicGenerator(glacialRing)).toBe(true);
    expect(isNonVolcanicGenerator(atollRing)).toBe(true);
    expect(isNonVolcanicGenerator(calderaRing)).toBe(false);

    const scratch = createVolcanicEmbersScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as VolcanicEmbersSkipReason,
      emberCount: 0,
      glowGain: 0,
      cacheHit: false,
      probes: 0,
    };
    const flatOcean: VolcanicEmbersHeightSampler = () => 0;
    const nightSun = { sunDir: [0.99, 0, -0.15] as const, sunVisible: 0 };
    const noonSun = { sunDir: [0.2, 0.2, 0.96] as const, sunVisible: 1 };

    // 1. volcanic-caldera-v1 yields rich ember density; 2nd frame hits warm cache (0 probes).
    const rNight = packVolcanicEmbersInto(
      scratch,
      calderaRing,
      makeView(),
      12.0,
      false,
      calderaRidgeSampler,
      nightSun,
      res,
      false,
    );
    expect(rNight.skip).toBe(false);
    expect(rNight.reason).toBe('ok');
    expect(rNight.emberCount).toBeGreaterThan(140);
    expect(rNight.glowGain).toBeGreaterThan(0.9);
    expect(rNight.cacheHit).toBe(false);
    expect(rNight.probes).toBeGreaterThan(0);
    expect(scratch.uniforms[2]).toBeCloseTo(VOLCANIC_EMBERS_MAX_HDR_CAP, 5);
    expect(scratch.uniforms[3]).toBe(1);

    const nightGlow = rNight.glowGain;
    const rDay = packVolcanicEmbersInto(
      scratch,
      calderaRing,
      makeView({ s: 1205 }),
      14.0,
      false,
      calderaRidgeSampler,
      noonSun,
      res,
      false,
    );
    expect(rDay.skip).toBe(false);
    expect(rDay.cacheHit).toBe(true);
    expect(rDay.probes).toBe(0);
    // Night/twilight glows strictly stronger than bright noon.
    expect(nightGlow).toBeGreaterThan(rDay.glowGain + 0.3);

    // 2. reducedMotion freezes animTimeS = 0 & motionScale = 0.
    const rRm = packVolcanicEmbersInto(
      scratch,
      calderaRing,
      makeView({ s: 1205 }),
      888.0,
      true,
      calderaRidgeSampler,
      nightSun,
      res,
      false,
    );
    expect(rRm.skip).toBe(false);
    expect(scratch.uniforms[0]).toBe(0);
    expect(scratch.uniforms[3]).toBe(0);

    // 3. Glacial, atoll, flat/ocean, high-altitude, vacuum, and wrecked fast-skip cleanly.
    expect(
      packVolcanicEmbersInto(
        scratch,
        glacialRing,
        makeView(),
        12.0,
        false,
        calderaRidgeSampler,
        nightSun,
        res,
        false,
      ).reason,
    ).toBe('non-volcanic');
    expect(
      packVolcanicEmbersInto(
        scratch,
        atollRing,
        makeView(),
        12.0,
        false,
        calderaRidgeSampler,
        nightSun,
        res,
        false,
      ).reason,
    ).toBe('non-volcanic');
    expect(
      packVolcanicEmbersInto(
        scratch,
        calderaRing,
        makeView(),
        12.0,
        false,
        flatOcean,
        nightSun,
        res,
        false,
      ).reason,
    ).toBe('no-vents');
    expect(
      packVolcanicEmbersInto(
        scratch,
        calderaRing,
        makeView({ h: 250 + VOLCANIC_EMBERS_MAX_AGL_M + 50 }),
        12.0,
        false,
        calderaRidgeSampler,
        nightSun,
        res,
        false,
      ).reason,
    ).toBe('high-altitude');
    expect(
      packVolcanicEmbersInto(
        scratch,
        { ...calderaRing, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        makeView(),
        12.0,
        false,
        calderaRidgeSampler,
        nightSun,
        res,
        false,
      ).reason,
    ).toBe('vacuum');
    expect(
      packVolcanicEmbersInto(
        scratch,
        { ...calderaRing, condition: 'wrecked' },
        makeView(),
        12.0,
        false,
        calderaRidgeSampler,
        nightSun,
        res,
        false,
      ).reason,
    ).toBe('wrecked');

    // 4. O'Neill Option B window-strip exclusion works for BOTH even (bands = 6) and odd (bands = 3).
    for (const bands of [6, 3] as const) {
      const oneill: RingSpec = {
        ...calderaRing,
        ends: 'caps',
        bands,
        radiusM: 3260,
        circumferenceM: 20480,
        widthM: 8000,
      };
      const landCenterS = oneill.circumferenceM / 12; // ~1706.7 m
      const windowCenterS = (3 * oneill.circumferenceM) / 12; // ~5120 m
      expect(isEmberInOneillWindow(oneill, landCenterS)).toBe(false);
      expect(isEmberInOneillWindow(oneill, windowCenterS)).toBe(true);

      const onWin = packVolcanicEmbersInto(
        scratch,
        oneill,
        makeView({ s: windowCenterS }),
        12.0,
        false,
        calderaRidgeSampler,
        nightSun,
        res,
        false,
      );
      expect(onWin.skip).toBe(true);
      expect(onWin.reason).toBe('no-vents');

      const onLand = packVolcanicEmbersInto(
        scratch,
        oneill,
        makeView({ s: landCenterS }),
        12.0,
        false,
        calderaRidgeSampler,
        nightSun,
        res,
        false,
      );
      expect(onLand.skip).toBe(false);
      expect(onLand.emberCount).toBeGreaterThan(80);
    }
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA internal viewport and falls back cleanly when depthless', async () => {
    const calderaRing: RingSpec = { ...debugRing(), generator: 'volcanic-caldera-v1' };
    const { device, writeBuffer, createShaderModule } = makeMockDevice(true);
    const pass = new VolcanicEmbersPass({ heightSampler: calderaRidgeSampler });
    await pass.init(device, calderaRing);
    // Lazy boot: init() compiles 0 GPU resources until warmupGpu() or first active encode().
    expect(createShaderModule).not.toHaveBeenCalled();
    await pass.warmupGpu();
    expect(pass.usedF16).toBe(true);
    expect(createShaderModule.mock.calls[0]?.[0]?.code).toContain('enable f16;');

    pass.setDebugOverride({ sunDir: [0.99, 0, -0.1], sunVisible: 0 });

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
    expect(pass.lastEmberCount).toBeGreaterThan(100);
    expect(co.sharedDraw).toHaveBeenCalledWith(6, pass.lastEmberCount);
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
    expect(dl.draw).toHaveBeenCalledWith(6, pass.lastEmberCount);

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

  it('guards missing standalone targets before GPU writes, allows coalesced encoding without standalone views, and supports sync pipeline fallback', async () => {
    const calderaRing: RingSpec = { ...debugRing(), generator: 'volcanic-caldera-v1' };
    const { device, writeBuffer } = makeMockDevice(false);
    const syncCreate = vi.fn(() => ({ label: 'sync-pipe' }) as unknown as GPURenderPipeline);
    const fallbackDevice = {
      ...device,
      createRenderPipeline: syncCreate,
      createRenderPipelineAsync: vi.fn(async () => {
        throw new Error('async pipeline unavailable');
      }),
    } as unknown as GPUDevice;

    const pass = new VolcanicEmbersPass({ heightSampler: calderaRidgeSampler });
    await pass.init(fallbackDevice, calderaRing);
    expect(syncCreate).toHaveBeenCalledTimes(0);
    await pass.warmupGpu();
    expect(syncCreate).toHaveBeenCalledTimes(1);
    expect(pass.usedF16).toBe(false);
    pass.setDebugOverride({ sunDir: [0.99, 0, -0.1], sunVisible: 0 });

    const standaloneBad = makeFrameCtx(makeView(), { sharedMode: 'none' });
    (standaloneBad.ctx as { colorView?: unknown }).colorView = undefined;
    (standaloneBad.ctx as { encoder?: unknown }).encoder = { beginRenderPass: undefined };
    writeBuffer.mockClear();
    pass.encode(standaloneBad.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    const coalescedOnly = makeFrameCtx(makeView(), { sharedMode: 'readonly-depth' });
    (coalescedOnly.ctx as { colorView?: unknown }).colorView = undefined;
    (coalescedOnly.ctx as { depthView?: unknown }).depthView = undefined;
    pass.encode(coalescedOnly.ctx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(coalescedOnly.sharedDraw).toHaveBeenCalledWith(6, pass.lastEmberCount);

    pass.destroy();
  });

  it('hardens wrapVolcanicEmbersAbsS, Option B band pairs, trimmed skips, negative timeS, WGSL safety, f16->f32 fallback, standalone viewport, and steady upload dedup', async () => {
    const calderaRing: RingSpec = { ...debugRing(), generator: 'volcanic-caldera-v1' };

    // Overflow-safe wrap at ts0 = 1e305 and -0 -> 0.
    const wrappedHuge = wrapVolcanicEmbersAbsS({ ts0: 1e305, s: -80 }, calderaRing.circumferenceM);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(calderaRing.circumferenceM);
    expect(
      Object.is(wrapVolcanicEmbersAbsS({ ts0: 0, s: -0 }, calderaRing.circumferenceM), 0),
    ).toBe(true);

    // isCappedCylinder-guarded Option B band pairs.
    expect(
      volcanicEmbersOneillBandPairCount({
        ...calderaRing,
        ends: 'rim',
        generator: 'oneill-banded-v1',
        bands: undefined,
      }),
    ).toBe(0);
    expect(
      volcanicEmbersOneillBandPairCount({
        ...calderaRing,
        ends: 'caps',
        generator: 'oneill-banded-v1',
        bands: undefined,
      }),
    ).toBe(3);
    expect(volcanicEmbersOneillBandPairCount({ ...calderaRing, ends: 'caps', bands: 0 })).toBe(0);
    expect(volcanicEmbersOneillBandPairCount({ ...calderaRing, ends: 'caps', bands: 6 })).toBe(3);
    expect(volcanicEmbersOneillBandPairCount({ ...calderaRing, ends: 'caps', bands: 3 })).toBe(3);
    expect(volcanicEmbersOneillBandPairCount({ ...calderaRing, ends: 'caps', bands: 100 })).toBe(
      12,
    );

    // Trimmed lowercase wrecked & non-volcanic skips, plus negative timeS wrapped into [0, 3600).
    expect(isNonVolcanicGenerator({ ...calderaRing, generator: '  GLACIAL-ICECAP-V1  ' })).toBe(
      true,
    );
    const scratch = createVolcanicEmbersScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as VolcanicEmbersSkipReason,
      emberCount: 0,
      glowGain: 0,
      cacheHit: false,
      probes: 0,
    };
    expect(
      packVolcanicEmbersInto(
        scratch,
        {
          ...calderaRing,
          condition: '  WRECKED  ' as unknown as RingSpec['condition'],
        },
        makeView(),
        10,
        false,
        calderaRidgeSampler,
        null,
        res,
        false,
      ).reason,
    ).toBe('wrecked');

    const negTimeRes = packVolcanicEmbersInto(
      scratch,
      calderaRing,
      makeView(),
      -25.5,
      false,
      calderaRidgeSampler,
      { sunDir: [0.99, 0, -0.15], sunVisible: 0 },
      res,
      false,
    );
    expect(negTimeRes.skip).toBe(false);
    expect(scratch.uniforms[0]).toBeGreaterThanOrEqual(0);
    expect(scratch.uniforms[0]).toBeLessThan(3600);

    // WGSL invariants across f32 & f16.
    for (const wgsl of [VOLCANIC_EMBERS_SHADER_WGSL, VOLCANIC_EMBERS_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('clampVolcanicEmberHdr(');
      expect(wgsl).toContain('veCulledVOut(');
      expect(wgsl).not.toMatch(/\bnormalize\s*\(/);
      expect(wgsl).not.toMatch(/\bdiscard\b/);
    }

    // shader-f16 -> f32 compile fallback, standalone 5-arg viewport, and steady-state upload dedup.
    let writeCalls = 0;
    let shaderAttempts = 0;
    const fallbackDevice = {
      features: { has: (feat: string) => feat === 'shader-f16' },
      createShaderModule: (desc: { code: string }) => {
        shaderAttempts++;
        if (desc.code.includes('enable f16;')) {
          throw new Error('synthetic f16 failure');
        }
        return {} as GPUShaderModule;
      },
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
      createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer: () => {
          writeCalls++;
        },
      },
    } as unknown as GPUDevice;

    const pass = new VolcanicEmbersPass({ heightSampler: calderaRidgeSampler });
    await pass.init(fallbackDevice, calderaRing);
    expect(shaderAttempts).toBe(0);
    await pass.warmupGpu();
    expect(shaderAttempts).toBe(2);
    expect(pass.usedF16).toBe(false);
    pass.setDebugOverride({ sunDir: [0.99, 0, -0.1], sunVisible: 0 });

    const standaloneViewports: number[][] = [];
    const standaloneScissors: number[][] = [];
    const saCtx = {
      ring: calderaRing,
      view: makeView(),
      width: 1920,
      height: 1080,
      timeS: 12.0,
      dtS: 1 / 60,
      quality: 'high',
      colorView: { id: 'c' } as unknown as GPUTextureView,
      depthView: { id: 'd' } as unknown as GPUTextureView,
      frameUniforms: { id: 'fu' } as unknown as GPUBuffer,
      targets: { internalWidth: 960, internalHeight: 540 },
      encoder: {
        beginRenderPass: () => ({
          setViewport: (...args: number[]) => standaloneViewports.push(args),
          setScissorRect: (...args: number[]) => standaloneScissors.push(args),
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {},
        }),
      } as unknown as GPUCommandEncoder,
    } as unknown as HifiFrameContext;

    pass.encode(saCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(standaloneViewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect(standaloneScissors).toEqual([[0, 0, 960, 540]]);
    const writesAfterFirst = writeCalls;

    pass.encode(saCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(writesAfterFirst);

    pass.destroy();
  });
});
