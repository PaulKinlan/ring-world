import { type FrameContext, floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createLenticularCapsPass, {
  buildLenticularCapsShaderWgsl,
  flag,
  LENTICULAR_CAPS_PASS_ORDER,
  LENTICULAR_CAPS_SHADER_F16_WGSL,
  LENTICULAR_CAPS_SHADER_WGSL,
  LENTICULAR_VERTS_PER_TIER,
  LenticularCapsPass,
} from './pass.ts';
import {
  computeLenticularPeakFloorM,
  createLenticularCapsScratch,
  isLenticularInOneillWindow,
  LENTICULAR_CAPS_CYLINDER_CEILING_FRAC,
  LENTICULAR_CAPS_FLAG,
  LENTICULAR_CAPS_INSTANCE_FLOATS,
  LENTICULAR_CAPS_MAX_ALPHA,
  type LenticularCapsSkipReason,
  type LenticularHeightSampler,
  packLenticularCapsInto,
  wrapLenticularCapsAbsS,
} from './placement.ts';

function makeView(overrides: Partial<FrameContext['view']> = {}): FrameContext['view'] {
  return {
    tick: 1,
    tickTimeMs: 16.6,
    timeS: 12.0,
    ts0: 0,
    s: 1200,
    u: 0,
    h: 550,
    prevTs0: 0,
    prevS: 1200,
    prevU: 0,
    prevH: 550,
    yaw: 0,
    pitch: 0.08,
    fovRad: (60 * Math.PI) / 180,
    lookConsumedX: 0,
    lookConsumedY: 0,
    mode: 1,
    ...overrides,
  };
}

/** Deterministic periodic alpine cone range (640 m spacing) for reliable peak placement tests. */
const alpinePeaksSampler: LenticularHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const ws = ts0 * TILE_BASE_M + sOffsetM;
  const ls = floorMod(ws, 640) - 320;
  const lu = floorMod(uM + 320, 640) - 320;
  const r2 = ls * ls + lu * lu;
  return 60 + 540 * Math.exp(-r2 / (2 * 140 * 140));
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

describe('LenticularCapsPass (?flags=lenticular-caps)', () => {
  it('exports auto-discovery flag, unused order 317, and shader invariants', () => {
    expect(flag).toBe(LENTICULAR_CAPS_FLAG);
    expect(LENTICULAR_CAPS_PASS_ORDER).toBe(317);
    const pass = createLenticularCapsPass();
    expect(pass.name).toBe('lenticular-caps');
    expect(pass.order).toBe(317);

    const f32Wgsl = buildLenticularCapsShaderWgsl(false);
    const f16Wgsl = buildLenticularCapsShaderWgsl(true);
    expect(LENTICULAR_CAPS_SHADER_WGSL).toBe(f32Wgsl);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('cylinderCamRelPos(');
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
  });

  it('detects isolated peaks, rejects flat plateaus/oceans, caches warm frames, enforces Option B windows & cylinder 0.55*R ceiling', () => {
    const ring = debugRing();
    const scratch = createLenticularCapsScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as LenticularCapsSkipReason,
      peakCount: 0,
      tierCount: 0,
      cacheHit: false,
      probes: 0,
    };
    const flatPlateau: LenticularHeightSampler = () => 600;
    const ocean: LenticularHeightSampler = () => 0;
    const daySun = { sunDir: [0.4, 0.2, 0.88] as const, sunVisible: 1 };

    expect(computeLenticularPeakFloorM(ring)).toBe(190);

    // 1. Prominent alpine peaks spawn 2-3 stacked lenticular tiers; 2nd frame hits warm cache (0 probes).
    const r1 = packLenticularCapsInto(
      scratch,
      ring,
      makeView(),
      12.0,
      false,
      alpinePeaksSampler,
      daySun,
      res,
      false,
    );
    expect(r1.skip).toBe(false);
    expect(r1.reason).toBe('ok');
    expect(r1.peakCount).toBeGreaterThan(4);
    expect(r1.tierCount).toBeGreaterThanOrEqual(r1.peakCount * 2);
    expect(r1.cacheHit).toBe(false);
    expect(r1.probes).toBeGreaterThan(0);
    expect(scratch.uniforms[2]).toBeCloseTo(LENTICULAR_CAPS_MAX_ALPHA, 5);
    expect(scratch.uniforms[1]).toBe(1);

    const r2 = packLenticularCapsInto(
      scratch,
      ring,
      makeView({ s: 1210 }),
      14.0,
      false,
      alpinePeaksSampler,
      daySun,
      res,
      false,
    );
    expect(r2.skip).toBe(false);
    expect(r2.cacheHit).toBe(true);
    expect(r2.probes).toBe(0);

    // 2. reducedMotion freezes animTimeS = 0 and motionScale = 0.
    const rRm = packLenticularCapsInto(
      scratch,
      ring,
      makeView({ s: 1210 }),
      888.0,
      true,
      alpinePeaksSampler,
      daySun,
      res,
      false,
    );
    expect(rRm.skip).toBe(false);
    expect(scratch.uniforms[0]).toBe(0);
    expect(scratch.uniforms[1]).toBe(0);

    // 3. Flat high plateau & ocean reject cleanly with no-peaks.
    expect(
      packLenticularCapsInto(
        scratch,
        ring,
        makeView(),
        12.0,
        false,
        flatPlateau,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('no-peaks');
    expect(
      packLenticularCapsInto(scratch, ring, makeView(), 12.0, false, ocean, daySun, res, false)
        .reason,
    ).toBe('no-peaks');

    // 4. Vacuum & wrecked fast-skip cleanly.
    expect(
      packLenticularCapsInto(
        scratch,
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        makeView(),
        12.0,
        false,
        alpinePeaksSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('vacuum');
    expect(
      packLenticularCapsInto(
        scratch,
        { ...ring, condition: 'wrecked' },
        makeView(),
        12.0,
        false,
        alpinePeaksSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('wrecked');

    // 5. O'Neill Option B (bands = 6): Land Strip 0 active with every tier <= 0.55 * R;
    //    Window Strip 0 excluded when peaks only exist inside the window strip.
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
    expect(isLenticularInOneillWindow(oneillBanded, landCenterS)).toBe(false);
    expect(isLenticularInOneillWindow(oneillBanded, windowCenterS)).toBe(true);

    // Peak placed exclusively on Window Strip 0 must be completely excluded (0 tiers).
    const windowOnlyPeak: LenticularHeightSampler = (_r, ts0, sOff, uM) => {
      const ws = floorMod(ts0 * TILE_BASE_M + sOff, oneillBanded.circumferenceM);
      const dS = ws - windowCenterS;
      return 60 + 500 * Math.exp(-(dS * dS + uM * uM) / (2 * 160 * 160));
    };
    const onWin = packLenticularCapsInto(
      scratch,
      oneillBanded,
      makeView({ s: windowCenterS }),
      12.0,
      false,
      windowOnlyPeak,
      daySun,
      res,
      false,
    );
    expect(onWin.skip).toBe(true);
    expect(onWin.reason).toBe('no-peaks');

    // Peaks on Land Strip 0 render cleanly and stay strictly <= 0.55 * R.
    const onLand = packLenticularCapsInto(
      scratch,
      oneillBanded,
      makeView({ s: landCenterS }),
      12.0,
      false,
      alpinePeaksSampler,
      daySun,
      res,
      false,
    );
    expect(onLand.skip).toBe(false);
    expect(onLand.tierCount).toBeGreaterThan(4);
    const maxAllowedH = oneillBanded.radiusM * LENTICULAR_CAPS_CYLINDER_CEILING_FRAC;
    for (let i = 0; i < onLand.tierCount; i++) {
      const tierH = scratch.instances[i * LENTICULAR_CAPS_INSTANCE_FLOATS + 2] ?? 0;
      expect(tierH).toBeLessThanOrEqual(maxAllowedH);
    }
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA internal viewport and falls back cleanly when depthless', async () => {
    const ring = debugRing();
    const { device, writeBuffer, createShaderModule } = makeMockDevice(true);
    const pass = new LenticularCapsPass({ heightSampler: alpinePeaksSampler });
    await pass.init(device, ring);
    expect(pass.usedF16).toBe(true);
    expect(createShaderModule.mock.calls[0]?.[0]?.code).toContain('enable f16;');

    pass.setDebugOverride({ sunDir: [0.3, 0.2, 0.9], sunVisible: 1 });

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
    expect(pass.lastTierCount).toBeGreaterThan(4);
    expect(co.sharedDraw).toHaveBeenCalledWith(LENTICULAR_VERTS_PER_TIER, pass.lastTierCount);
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
    expect(dl.draw).toHaveBeenCalledWith(LENTICULAR_VERTS_PER_TIER, pass.lastTierCount);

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

  it('configures dynres 5-arg applySharedColorViewport on standalone fallback, coalesces readonly-depth, and guards missing beginRenderPass', async () => {
    const ring = debugRing();
    const { device } = makeMockDevice(true);
    const pass = new LenticularCapsPass({ heightSampler: alpinePeaksSampler });
    await pass.init(device, ring);
    pass.setDebugOverride({ sunDir: [0.3, 0.2, 0.9], sunVisible: 1 });

    const ro = makeFrameCtx(makeView(), {
      width: 1920,
      height: 1080,
      internalWidth: 1280,
      internalHeight: 720,
      sharedMode: 'readonly-depth',
    });
    pass.encode(ro.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(ro.sharedSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);

    const standaloneViewport = vi.fn();
    const standaloneScissor = vi.fn();
    const standalone = makeFrameCtx(makeView(), {
      width: 1920,
      height: 1080,
      internalWidth: 960,
      internalHeight: 540,
      sharedMode: 'none',
    });
    pass.encode({
      ...standalone.ctx,
      encoder: {
        beginRenderPass: () => ({
          setViewport: standaloneViewport,
          setScissorRect: standaloneScissor,
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        }),
      } as unknown as GPUCommandEncoder,
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(standaloneViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(standaloneScissor).toHaveBeenCalledWith(0, 0, 960, 540);

    pass.encode({
      ...standalone.ctx,
      encoder: {} as unknown as GPUCommandEncoder,
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.destroy();
  });

  it('hardens wrapLenticularCapsAbsS at ts0=1e305, trimmed wrecked & numeric seed, negative timeS, Metal-3 HDR cap, f16->f32 fallback, pre-writeBuffer guard, and 0-byte upload dedup', async () => {
    const ring = debugRing();
    const circ = ring.circumferenceM;

    const hugeWrapped = wrapLenticularCapsAbsS({ ts0: 1e305, s: 99.5 }, circ);
    expect(Number.isFinite(hugeWrapped)).toBe(true);
    expect(hugeWrapped).toBeGreaterThanOrEqual(0);
    expect(hugeWrapped).toBeLessThan(circ);
    expect(Object.is(wrapLenticularCapsAbsS({ ts0: 0, s: -0 }, circ), 0)).toBe(true);

    const scratch = createLenticularCapsScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as LenticularCapsSkipReason,
      peakCount: 0,
      tierCount: 0,
      cacheHit: false,
      probes: 0,
    };
    const daySun = { sunDir: [0.4, 0.2, 0.88] as const, sunVisible: 1 };
    expect(
      packLenticularCapsInto(
        scratch,
        { ...ring, condition: '  WRecked ' as never },
        makeView(),
        12,
        false,
        alpinePeaksSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('wrecked');
    expect(
      packLenticularCapsInto(
        scratch,
        { ...ring, wrecked: true } as RingSpec,
        makeView(),
        12,
        false,
        alpinePeaksSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('wrecked');
    expect(isLenticularInOneillWindow(ring, Number.NaN, 280)).toBe(false);

    const negTimeRes = packLenticularCapsInto(
      scratch,
      { ...ring, seed: 12345 as unknown as bigint },
      makeView({ ts0: 1e305 }),
      -25,
      false,
      alpinePeaksSampler,
      daySun,
      res,
      false,
    );
    expect(negTimeRes.skip).toBe(false);
    expect(scratch.uniforms[0]).toBeCloseTo(3575, 4);

    // Static Metal-3 WGSL safety: offscreen cull, safeLenticularUnit, clampLenticularHdr, zero bare normalize/self-equality.
    expect(LENTICULAR_CAPS_SHADER_F16_WGSL).toBe(buildLenticularCapsShaderWgsl(true));
    for (const src of [LENTICULAR_CAPS_SHADER_WGSL, LENTICULAR_CAPS_SHADER_F16_WGSL]) {
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).toContain('fn safeLenticularUnit');
      expect(src).toContain('fn clampLenticularHdr');
      expect(src).toContain('cap / max(peak, 1e-6)');
      expect(src).not.toMatch(/\bnormalize\s*\(/);
      expect(src).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
    }

    // shader-f16 -> f32 compile fallback, pre-writeBuffer standalone guard, coalesced-without-standalone, and 0-byte dedup.
    const compiledCodes: string[] = [];
    let attempt = 0;
    const writeBuffer = vi.fn();
    const fallbackDevice = {
      features: { has: (feat: string) => feat === 'shader-f16' },
      createShaderModule: vi.fn(({ code }: { code: string }) => {
        compiledCodes.push(code);
        return { code } as unknown as GPUShaderModule;
      }),
      createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
      createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
      createRenderPipelineAsync: vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('simulated-f16-error');
        return {} as GPURenderPipeline;
      }),
      createRenderPipeline: vi.fn(() => {
        if (attempt === 1) throw new Error('simulated-f16-sync-error');
        return {} as GPURenderPipeline;
      }),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
      createBindGroup: vi.fn(() => ({}) as unknown as GPUBindGroup),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = new LenticularCapsPass({ heightSampler: alpinePeaksSampler });
    await pass.init(fallbackDevice, ring);
    expect(pass.usedF16).toBe(false);
    expect(compiledCodes.length).toBe(2);
    expect(compiledCodes[0]).toContain('enable f16;');
    expect(compiledCodes[1]).not.toContain('enable f16;');
    pass.setDebugOverride(daySun);

    // Missing standalone beginRenderPass skips BEFORE any writeBuffer!
    pass.encode({
      view: makeView({ ts0: 1e305 }),
      width: 1920,
      height: 1080,
      timeS: 12,
      frameUniforms: {} as GPUBuffer,
      encoder: {} as GPUCommandEncoder,
    } as unknown as FrameContext);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(0);

    // Coalesced draw works without standalone views; steady-state reducedMotion uploads 0 bytes!
    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const frameUniforms = {} as GPUBuffer;
    pass.setReducedMotion(true);
    pass.encode({
      view: makeView({ ts0: 1e305 }),
      width: 1920,
      height: 1080,
      timeS: 10,
      frameUniforms,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(writeBuffer).toHaveBeenCalledTimes(2);

    writeBuffer.mockClear();
    pass.encode({
      view: makeView({ ts0: 1e305 }),
      width: 1920,
      height: 1080,
      timeS: 999,
      frameUniforms,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(0);
    pass.destroy();
  });
});
