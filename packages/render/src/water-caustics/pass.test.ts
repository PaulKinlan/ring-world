import type { FrameContext, RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createWaterCausticsPass, {
  buildWaterCausticsShaderWgsl,
  flag,
  WATER_CAUSTICS_PASS_ORDER,
  WATER_CAUSTICS_SHADER_F16_WGSL,
  WATER_CAUSTICS_SHADER_WGSL,
  WaterCausticsPass,
} from './pass.ts';
import {
  computeWaterCausticsStrength,
  createWaterCausticsScratch,
  isCausticInOneillWindow,
  packWaterCausticsInto,
  WATER_CAUSTICS_FLAG,
  WATER_CAUSTICS_MAX_ALT_M,
  WATER_CAUSTICS_MAX_HDR_CAP,
  type WaterCausticsHeightSampler,
  type WaterCausticsSkipReason,
  waterCausticsOneillBandPairCount,
  wrapWaterCausticsAbsS,
} from './placement.ts';

function makeView(overrides: Partial<FrameContext['view']> = {}): FrameContext['view'] {
  return {
    tick: 1,
    tickTimeMs: 16.6,
    timeS: 12.0,
    ts0: 0,
    s: 1200,
    u: 0,
    h: 24,
    prevTs0: 0,
    prevS: 1200,
    prevU: 0,
    prevH: 24,
    yaw: 0,
    pitch: -0.5,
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
    sharedMode?: 'none' | 'depthless' | 'has-depth' | 'readonly-depth';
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
    setViewport,
    setScissorRect,
    beginRenderPass,
    sharedDraw,
    sharedSetViewport,
    sharedSetScissorRect,
  };
}

describe('WaterCausticsPass (?flags=water-caustics)', () => {
  it('exports auto-discovery flag, unused order 283, and shader invariants', () => {
    expect(flag).toBe(WATER_CAUSTICS_FLAG);
    expect(WATER_CAUSTICS_PASS_ORDER).toBe(283);
    const pass = createWaterCausticsPass();
    expect(pass.name).toBe('water-caustics');
    expect(pass.order).toBe(283);

    const f32Wgsl = buildWaterCausticsShaderWgsl(false);
    const f16Wgsl = buildWaterCausticsShaderWgsl(true);
    expect(WATER_CAUSTICS_SHADER_WGSL).toBe(f32Wgsl);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('cylinderCamRelPos(');
    expect(f32Wgsl).toContain('@interpolate(flat, either) colorGain');
    expect(f32Wgsl).toContain('@interpolate(flat, either) envBase');
    expect(f32Wgsl).toContain('evalCausticFilaments3(');
    expect(f32Wgsl).not.toMatch(/\bdiscard\b/);
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
  });

  it('enforces airless, wrecked, dry, night, high-altitude, deep-ocean, dry-land, and Option B window skips + warm cache', () => {
    const ring = debugRing();
    const scratch = createWaterCausticsScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as WaterCausticsSkipReason,
      patchCount: 0,
      strength: 0,
      cacheHit: false,
      probes: 0,
    };
    const lagoonSampler: WaterCausticsHeightSampler = () => -2.5;
    const drySampler: WaterCausticsHeightSampler = () => 18.0;
    const deepSampler: WaterCausticsHeightSampler = () => -42.0;
    const daySun = { sunDir: [0.4, 0.2, 0.85] as const, sunVisible: 1 };

    // 1. Shallow lagoon active, 2nd frame in same cell hits warm cache with 0 probes.
    const r1 = packWaterCausticsInto(
      scratch,
      ring,
      makeView(),
      12.0,
      false,
      lagoonSampler,
      daySun,
      res,
      false,
    );
    expect(r1.skip).toBe(false);
    expect(r1.reason).toBe('ok');
    expect(r1.patchCount).toBeGreaterThan(60);
    expect(r1.cacheHit).toBe(false);
    expect(r1.probes).toBeGreaterThan(0);
    expect(scratch.uniforms[2]).toBeCloseTo(WATER_CAUSTICS_MAX_HDR_CAP, 5);
    expect(scratch.uniforms[3]).toBe(1);

    const r2 = packWaterCausticsInto(
      scratch,
      ring,
      makeView({ s: 1204 }),
      13.5,
      false,
      lagoonSampler,
      daySun,
      res,
      false,
    );
    expect(r2.skip).toBe(false);
    expect(r2.cacheHit).toBe(true);
    expect(r2.probes).toBe(0);

    // 2. reducedMotion strictly freezes animTimeS = 0 & motionScale = 0.
    const rRm = packWaterCausticsInto(
      scratch,
      ring,
      makeView({ s: 1204 }),
      999.0,
      true,
      lagoonSampler,
      daySun,
      res,
      false,
    );
    expect(rRm.skip).toBe(false);
    expect(scratch.uniforms[0]).toBe(0);
    expect(scratch.uniforms[3]).toBe(0);

    // 3. Dry land & deep ocean (< -10 m) skip with no-shallows.
    expect(
      packWaterCausticsInto(scratch, ring, makeView(), 12.0, false, drySampler, daySun, res, false)
        .reason,
    ).toBe('no-shallows');
    expect(
      packWaterCausticsInto(scratch, ring, makeView(), 12.0, false, deepSampler, daySun, res, false)
        .reason,
    ).toBe('no-shallows');

    // 4. Environment & sun fast-skips.
    expect(
      packWaterCausticsInto(
        scratch,
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        makeView(),
        12.0,
        false,
        lagoonSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('vacuum');
    expect(
      packWaterCausticsInto(
        scratch,
        { ...ring, condition: 'wrecked' },
        makeView(),
        12.0,
        false,
        lagoonSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('wrecked');
    expect(
      packWaterCausticsInto(
        scratch,
        { ...ring, oceanFraction: 0 },
        makeView(),
        12.0,
        false,
        lagoonSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('dry-world');
    expect(
      packWaterCausticsInto(
        scratch,
        ring,
        makeView({ h: WATER_CAUSTICS_MAX_ALT_M + 10 }),
        12.0,
        false,
        lagoonSampler,
        daySun,
        res,
        false,
      ).reason,
    ).toBe('high-altitude');
    expect(
      packWaterCausticsInto(
        scratch,
        ring,
        makeView(),
        12.0,
        false,
        lagoonSampler,
        { sunDir: [0.999, 0, 0.02], sunVisible: 1 },
        res,
        false,
      ).reason,
    ).toBe('night');
    expect(computeWaterCausticsStrength(ring, 30, 1, 0.5)).toBeGreaterThan(0.8);

    // 5. O'Neill Option B (ends='caps', bands=6): Land Strip 0 active, Window Strip 0 excluded.
    const oneillBanded: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20480,
      widthM: 8000,
    };
    const landCenterS = oneillBanded.circumferenceM / 12; // ~1706.7 m (middle of Land Strip 0)
    const windowCenterS = (3 * oneillBanded.circumferenceM) / 12; // ~5120 m (middle of Window Strip 0)
    expect(isCausticInOneillWindow(oneillBanded, landCenterS)).toBe(false);
    expect(isCausticInOneillWindow(oneillBanded, windowCenterS)).toBe(true);

    const onLand = packWaterCausticsInto(
      scratch,
      oneillBanded,
      makeView({ s: landCenterS }),
      12.0,
      false,
      lagoonSampler,
      daySun,
      res,
      false,
    );
    expect(onLand.skip).toBe(false);
    expect(onLand.patchCount).toBeGreaterThan(20);

    const onWindow = packWaterCausticsInto(
      scratch,
      oneillBanded,
      makeView({ s: windowCenterS }),
      12.0,
      false,
      lagoonSampler,
      daySun,
      res,
      false,
    );
    expect(onWindow.skip).toBe(true);
    expect(onWindow.reason).toBe('no-shallows');
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA internal viewport and falls back cleanly when depthless', async () => {
    const ring = debugRing();
    const { device, writeBuffer, createShaderModule } = makeMockDevice(true);
    const pass = new WaterCausticsPass({ heightSampler: () => -2.2 });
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
    expect(pass.lastPatchCount).toBeGreaterThan(60);
    expect(co.sharedDraw).toHaveBeenCalledWith(6, pass.lastPatchCount);
    expect(co.sharedSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(co.sharedSetScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(co.beginRenderPass).not.toHaveBeenCalled();

    // 2. Depthless sharedColorPass falls back to standalone depthReadOnly render pass and
    //    applies 5-arg HiFi-TAA internal viewport/scissor cleanly.
    const dl = makeFrameCtx(makeView(), {
      width: 1920,
      height: 1080,
      internalWidth: 1280,
      internalHeight: 720,
      sharedMode: 'depthless',
    });
    pass.encode(dl.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(dl.sharedDraw).not.toHaveBeenCalled();
    expect(dl.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(dl.setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(dl.setScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(dl.draw).toHaveBeenCalledWith(6, pass.lastPatchCount);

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

  it('hardens overflow-safe wrap, defaulted Option B bands, trimmed wrecked skip, Metal-3 WGSL hygiene, f16 fallback & 0-byte upload dedup', async () => {
    for (const src of [WATER_CAUSTICS_SHADER_WGSL, WATER_CAUSTICS_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\b([a-zA-Z_]\w*(?:\.\w+)?)\s*([=!]=)\s*\1\b/);
      expect(src).not.toMatch(/\bdiscard\s*;/);
      expect(src).toContain('clampWaterCausticsHdr(');
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
    }

    const ring = debugRing();
    const circ = ring.circumferenceM;
    const hugeTs0 = 5 * 2 ** 1018;
    const wrapped = wrapWaterCausticsAbsS({ ts0: hugeTs0, s: 24 }, circ);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(circ);

    const cylDefault = {
      ...ring,
      ends: 'caps' as const,
      generator: '  ONEILL-BANDED-V1  ',
      bands: undefined,
    };
    expect(waterCausticsOneillBandPairCount(cylDefault)).toBe(3);
    expect(isCausticInOneillWindow(cylDefault, (3 * circ) / 12)).toBe(true);
    expect(waterCausticsOneillBandPairCount({ ...cylDefault, bands: 0 })).toBe(0);
    expect(waterCausticsOneillBandPairCount({ ...cylDefault, ends: 'rim' })).toBe(0);

    // Trimmed uppercase '  WRECKED  ' skips cleanly and negative timeS wraps into [0, 3600).
    const scratch = createWaterCausticsScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as WaterCausticsSkipReason,
      patchCount: 0,
      strength: 0,
      cacheHit: false,
      probes: 0,
    };
    expect(
      packWaterCausticsInto(
        scratch,
        { ...ring, condition: '  WRECKED  ' as RingSpec['condition'] },
        makeView(),
        12,
        false,
        () => -2.2,
        { sunDir: [0.2, 0.2, 0.9], sunVisible: 1 },
        res,
        false,
      ).reason,
    ).toBe('wrecked');

    packWaterCausticsInto(
      scratch,
      ring,
      makeView({ ts0: hugeTs0, s: 24 }),
      -10,
      false,
      () => -2.2,
      { sunDir: [0.2, 0.2, 0.9], sunVisible: 1 },
      res,
      false,
    );
    expect(res.skip).toBe(false);
    expect(scratch.uniforms[0]).toBeCloseTo(3590, 5);

    // f16 compile failure -> f32 fallback + coalesced without standalone views + 0-byte steady-state dedup.
    let moduleAttempts = 0;
    const writeBuffer = vi.fn();
    const device = {
      features: new Set(['shader-f16']),
      createShaderModule: vi.fn((desc: { code: string }) => {
        moduleAttempts++;
        return { isF16: desc.code.includes('enable f16;') };
      }),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipelineAsync: vi.fn(
        async (desc: { vertex?: { module?: { isF16?: boolean } } }) => {
          if (desc.vertex?.module?.isF16) {
            throw new Error('simulated f16 compile error');
          }
          return { label: 'f32-fallback' };
        },
      ),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      createBindGroup: vi.fn(() => ({})),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = new WaterCausticsPass({ reducedMotion: true, heightSampler: () => -2.2 });
    await pass.init(device, ring);
    expect(moduleAttempts).toBe(2);
    expect(pass.usedF16).toBe(false);
    expect(pass.usingF16).toBe(false);

    pass.setDebugOverride({ sunDir: [0.3, 0.2, 0.9], sunVisible: 1 });

    // Missing standalone encoder.beginRenderPass skips strictly before writeBuffer.
    pass.encode({
      device,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      ring,
      view: makeView(),
      width: 1280,
      height: 720,
      timeS: 12,
    } as unknown as HifiFrameContext);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    // Coalesced sharedColorPass works without standalone colorView/depthView/encoder & deduplicates static uploads.
    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    };
    const coalescedCtx = {
      device,
      frameUniforms: {} as GPUBuffer,
      ring,
      view: makeView(),
      width: 1280,
      height: 720,
      timeS: 12,
      sharedColorPass: {
        encoder: sharedEnc as unknown as GPURenderPassEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    } as unknown as HifiFrameContext;

    pass.encode(coalescedCtx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    const writesAfterFirst = writeBuffer.mock.calls.length;

    pass.encode(coalescedCtx);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer.mock.calls.length).toBe(writesAfterFirst);

    pass.destroy();
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('falls back to synchronous createRenderPipeline and guards encode before writeBuffer', async () => {
    const mock = makeMockDevice(false);
    const createRenderPipeline = vi.fn((desc: GPURenderPipelineDescriptor) => ({
      label: desc.label,
      depthStencil: desc.depthStencil,
    }));
    const syncOnlyDevice = {
      ...mock.device,
      createRenderPipelineAsync: undefined,
      createRenderPipeline,
    } as unknown as GPUDevice;

    const pass = new WaterCausticsPass();
    await pass.init(syncOnlyDevice, debugRing());
    expect(createRenderPipeline).toHaveBeenCalledTimes(1);

    pass.setHeightSampler(() => -1.8);
    pass.setDebugOverride({ sunDir: [0.32, 0.18, 0.93], sunVisible: 1 });
    const ring = debugRing();
    pass.setRing(ring);
    const view = makeView({ h: 24, pitch: -0.5 });

    // No sharedColorPass.encoder and no encoder.beginRenderPass -> skip before writeBuffer/createBindGroup.
    const noEnc = makeFrameCtx(view, { sharedMode: 'none' });
    (noEnc.ctx as { ring: RingSpec }).ring = ring;
    (noEnc.ctx as { encoder: unknown }).encoder = {};
    pass.encode(noEnc.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(mock.writeBuffer).not.toHaveBeenCalled();
    expect(mock.device.createBindGroup).not.toHaveBeenCalled();

    // sharedColorPass without .encoder -> fall back cleanly to standalone beginRenderPass.
    const partialShared = makeFrameCtx(view, { sharedMode: 'has-depth' });
    (partialShared.ctx as { ring: RingSpec }).ring = ring;
    (partialShared.ctx.sharedColorPass as unknown as { encoder?: unknown }).encoder = undefined;
    pass.encode(partialShared.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(partialShared.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(partialShared.draw).toHaveBeenCalledTimes(1);
    expect(partialShared.sharedDraw).not.toHaveBeenCalled();
    pass.destroy();
  });
});
