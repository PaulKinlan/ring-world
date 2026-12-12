import { type FrameContext, floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createSunGlitterPass, {
  buildSunGlitterShaderWgsl,
  flag,
  SUN_GLITTER_PASS_ORDER,
  SUN_GLITTER_SHADER_F16_WGSL,
  SUN_GLITTER_SHADER_WGSL,
  SunGlitterPass,
} from './pass.ts';
import {
  computeSunGlitterStrength,
  createSunGlitterScratch,
  isSunGlitterInOneillWindow,
  packSunGlitterInto,
  SUN_GLITTER_FLAG,
  SUN_GLITTER_MAX_HDR_CAP,
  type SunGlitterHeightSampler,
  type SunGlitterSkipReason,
  wrapSunGlitterAbsS,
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
    pitch: -0.18,
    fovRad: (60 * Math.PI) / 180,
    lookConsumedX: 0,
    lookConsumedY: 0,
    mode: 1,
    ...overrides,
  };
}

function makeMockDevice(hasF16 = true, failF16Compile = false) {
  const writeBuffer = vi.fn();
  const createBindGroup = vi.fn(() => ({ label: 'bg' }) as unknown as GPUBindGroup);
  const createShaderModule = vi.fn(({ code }: { code: string }) => {
    if (failF16Compile && code.includes('enable f16;')) {
      throw new Error('simulated f16 compile failure');
    }
    return { code } as unknown as GPUShaderModule;
  });
  const createRenderPipeline = vi.fn((desc: GPURenderPipelineDescriptor) => ({
    label: desc.label,
    depthStencil: desc.depthStencil,
  }));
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
    createRenderPipeline,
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

describe('SunGlitterPass (?flags=sun-glitter)', () => {
  it('exports auto-discovery flag, unused order 289, and shader invariants', () => {
    expect(flag).toBe(SUN_GLITTER_FLAG);
    expect(SUN_GLITTER_PASS_ORDER).toBe(289);
    const pass = createSunGlitterPass();
    expect(pass.name).toBe('sun-glitter');
    expect(pass.order).toBe(289);

    const f32Wgsl = buildSunGlitterShaderWgsl(false);
    const f16Wgsl = buildSunGlitterShaderWgsl(true);
    expect(SUN_GLITTER_SHADER_WGSL).toBe(f32Wgsl);
    expect(SUN_GLITTER_SHADER_F16_WGSL).toBe(f16Wgsl);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('cylinderCamRelPos(');
    expect(f32Wgsl).toContain('fn clampSunGlitterHdr(');
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
    expect(f32Wgsl).not.toMatch(/\bdiscard\s*;/);
    expect(f32Wgsl).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
  });

  it('enforces ocean-only bathymetry, warm cache, away-from-sun/night/vacuum/wrecked skips, reducedMotion, and Option B window exclusion', () => {
    const ring = debugRing();
    const scratch = createSunGlitterScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as SunGlitterSkipReason,
      patchCount: 0,
      strength: 0,
      sunElevRad: 0,
      cacheHit: false,
      probes: 0,
    };
    const oceanSampler: SunGlitterHeightSampler = () => -24.0;
    const beachSampler: SunGlitterHeightSampler = () => -0.2;
    const drySampler: SunGlitterHeightSampler = () => 18.0;
    const lowSun = { sunDir: [Math.cos(0.18), 0, Math.sin(0.18)] as const, sunVisible: 1 };

    // 1. Open ocean along solar azimuth populates glitter tiles; 2nd frame hits warm cache (0 probes).
    const r1 = packSunGlitterInto(
      scratch,
      ring,
      makeView(),
      1920,
      1080,
      12.0,
      false,
      oceanSampler,
      lowSun,
      res,
      false,
    );
    expect(r1.skip).toBe(false);
    expect(r1.reason).toBe('ok');
    expect(r1.patchCount).toBeGreaterThan(40);
    expect(r1.cacheHit).toBe(false);
    expect(r1.probes).toBeGreaterThan(0);
    expect(scratch.uniforms[2]).toBeCloseTo(SUN_GLITTER_MAX_HDR_CAP, 5);
    expect(scratch.uniforms[3]).toBe(1);

    const r2 = packSunGlitterInto(
      scratch,
      ring,
      makeView({ s: 1215 }),
      1920,
      1080,
      15.0,
      false,
      oceanSampler,
      lowSun,
      res,
      false,
    );
    expect(r2.skip).toBe(false);
    expect(r2.cacheHit).toBe(true);
    expect(r2.probes).toBe(0);

    // 2. reducedMotion freezes animTimeS = 0 and motionScale = 0.
    const rRm = packSunGlitterInto(
      scratch,
      ring,
      makeView({ s: 1215 }),
      1920,
      1080,
      987.5,
      true,
      oceanSampler,
      lowSun,
      res,
      false,
    );
    expect(rRm.skip).toBe(false);
    expect(scratch.uniforms[0]).toBe(0);
    expect(scratch.uniforms[3]).toBe(0);

    // 3. Dry land & shallow beach (> -0.5 m) skip cleanly with no-ocean.
    expect(
      packSunGlitterInto(
        scratch,
        ring,
        makeView(),
        1920,
        1080,
        12.0,
        false,
        drySampler,
        lowSun,
        res,
        false,
      ).reason,
    ).toBe('no-ocean');
    expect(
      packSunGlitterInto(
        scratch,
        ring,
        makeView(),
        1920,
        1080,
        12.0,
        false,
        beachSampler,
        lowSun,
        res,
        false,
      ).reason,
    ).toBe('no-ocean');

    // 4. Looking away from the sun (yaw = PI while sun is at +s) skips with away-from-sun.
    expect(
      packSunGlitterInto(
        scratch,
        ring,
        makeView({ yaw: Math.PI }),
        1920,
        1080,
        12.0,
        false,
        oceanSampler,
        lowSun,
        res,
        false,
      ).reason,
    ).toBe('away-from-sun');

    // 5. Night, vacuum, wrecked, dry-world fast-skips.
    expect(
      packSunGlitterInto(
        scratch,
        ring,
        makeView(),
        1920,
        1080,
        12.0,
        false,
        oceanSampler,
        { sunDir: [1, 0, 0.005], sunVisible: 1 },
        res,
        false,
      ).reason,
    ).toBe('night');
    expect(
      packSunGlitterInto(
        scratch,
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        makeView(),
        1920,
        1080,
        12.0,
        false,
        oceanSampler,
        lowSun,
        res,
        false,
      ).reason,
    ).toBe('vacuum');
    expect(
      packSunGlitterInto(
        scratch,
        { ...ring, condition: 'wrecked' },
        makeView(),
        1920,
        1080,
        12.0,
        false,
        oceanSampler,
        lowSun,
        res,
        false,
      ).reason,
    ).toBe('wrecked');
    expect(
      packSunGlitterInto(
        scratch,
        { ...ring, oceanFraction: 0 },
        makeView(),
        1920,
        1080,
        12.0,
        false,
        oceanSampler,
        lowSun,
        res,
        false,
      ).reason,
    ).toBe('dry-world');
    expect(computeSunGlitterStrength(ring, 1, 0.2)).toBeGreaterThan(0.9);

    // 6. O'Neill Option B (bands = 6): sun pointing along +u (axial) inside Window Strip 0 -> 0 tiles;
    //    same axial road inside Land Strip 0 -> active tiles!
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
    expect(isSunGlitterInOneillWindow(oneillBanded, landCenterS)).toBe(false);
    expect(isSunGlitterInOneillWindow(oneillBanded, windowCenterS)).toBe(true);

    // Sun pointing along +u (axial) so the glitter road stays on the same strip!
    const axialSun = { sunDir: [0, Math.cos(0.22), Math.sin(0.22)] as const, sunVisible: 1 };
    const windowOceanOnly: SunGlitterHeightSampler = (_r, ts0, sOff) => {
      const ws = floorMod(ts0 * TILE_BASE_M + sOff, oneillBanded.circumferenceM);
      return Math.abs(ws - windowCenterS) < 1600 ? -20 : 40;
    };
    const onWin = packSunGlitterInto(
      scratch,
      oneillBanded,
      makeView({ s: windowCenterS, u: -2000, yaw: Math.PI * 0.5 }),
      1920,
      1080,
      12.0,
      false,
      windowOceanOnly,
      axialSun,
      res,
      false,
    );
    expect(onWin.skip).toBe(true);
    expect(onWin.reason).toBe('no-ocean');

    const onLand = packSunGlitterInto(
      scratch,
      oneillBanded,
      makeView({ s: landCenterS, u: -2000, yaw: Math.PI * 0.5 }),
      1920,
      1080,
      12.0,
      false,
      oceanSampler,
      axialSun,
      res,
      false,
    );
    expect(onLand.skip).toBe(false);
    expect(onLand.patchCount).toBeGreaterThan(10);

    // 7. Overflow-safe wrapSunGlitterAbsS at ts0 = 1e305 + trimmed lowercase 'wrecked' + defaulted Option B.
    const wrappedHuge = wrapSunGlitterAbsS({ ts0: 1e305, s: 123.5 }, ring.circumferenceM);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapSunGlitterAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);
    expect(
      computeSunGlitterStrength(
        { ...ring, condition: ' WRECKED ' as RingSpec['condition'] },
        1,
        0.2,
      ),
    ).toBe(0);
    expect(
      isSunGlitterInOneillWindow(
        {
          ...oneillBanded,
          bands: undefined,
          generator: ' Oneill-Banded-V1 ' as RingSpec['generator'],
        },
        windowCenterS,
      ),
    ).toBe(true);
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA internal viewport and falls back cleanly when depthless', async () => {
    const ring = debugRing();
    const { device, writeBuffer, createShaderModule } = makeMockDevice(true);
    const pass = new SunGlitterPass({ heightSampler: () => -20 });
    await pass.init(device, ring);
    expect(pass.usedF16).toBe(true);
    expect(createShaderModule.mock.calls[0]?.[0]?.code).toContain('enable f16;');

    pass.setDebugOverride({ sunDir: [Math.cos(0.2), 0, Math.sin(0.2)], sunVisible: 1 });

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
    expect(pass.lastPatchCount).toBeGreaterThan(40);
    expect(co.sharedDraw).toHaveBeenCalledWith(6, pass.lastPatchCount);
    expect(co.sharedSetViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(co.sharedSetScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(co.beginRenderPass).not.toHaveBeenCalled();

    // 2. Steady-state reducedMotion skips both uniform & instance GPU uploads (0 bytes).
    pass.setReducedMotion(true);
    const rm1 = makeFrameCtx(makeView(), { timeS: 10, sharedMode: 'has-depth' });
    pass.encode(rm1.ctx);
    writeBuffer.mockClear();
    const rm2 = makeFrameCtx(makeView(), { timeS: 80, sharedMode: 'has-depth' });
    pass.encode(rm2.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();
    pass.setReducedMotion(false);

    // 3. Depthless sharedColorPass falls back to standalone depthReadOnly render pass.
    const dl = makeFrameCtx(makeView(), { sharedMode: 'depthless' });
    pass.encode(dl.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(dl.sharedDraw).not.toHaveBeenCalled();
    expect(dl.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(dl.draw).toHaveBeenCalledWith(6, pass.lastPatchCount);

    // 4. Inactive fast-skip executes 0 writes and 0 draws.
    writeBuffer.mockClear();
    pass.setActive(false);
    const off = makeFrameCtx(makeView(), { sharedMode: 'has-depth' });
    pass.encode(off.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(writeBuffer).not.toHaveBeenCalled();

    // 5. shader-f16 -> f32 compile fallback degrades cleanly.
    const fallbackMock = makeMockDevice(true, true);
    const fallbackPass = new SunGlitterPass({ heightSampler: () => -20 });
    await fallbackPass.init(fallbackMock.device, ring);
    expect(fallbackPass.usedF16).toBe(false);
    fallbackPass.destroy();

    pass.destroy();
    expect(pass.usedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('supports sync createRenderPipeline fallback, guards standalone targets before writeBuffer, applies 5-arg standalone viewport, and skips after destroy()', async () => {
    const ring = debugRing();
    const { device, writeBuffer } = makeMockDevice(false);
    (device as unknown as { createRenderPipelineAsync?: unknown }).createRenderPipelineAsync =
      undefined;
    (device as unknown as { createRenderPipeline: ReturnType<typeof vi.fn> }).createRenderPipeline =
      vi.fn(() => ({ label: 'sync-pipe' }));

    const pass = new SunGlitterPass({ heightSampler: () => -20 });
    await pass.init(device, ring);
    expect(pass.usedF16).toBe(false);
    pass.setDebugOverride({ sunDir: [Math.cos(0.2), 0, Math.sin(0.2)], sunVisible: 1 });

    // Missing standalone beginRenderPass or colorView returns before writeBuffer.
    const badEnc = makeFrameCtx(makeView(), { sharedMode: 'none' });
    badEnc.ctx.encoder = {} as unknown as GPUCommandEncoder;
    pass.encode(badEnc.ctx);
    const badColor = makeFrameCtx(makeView(), { sharedMode: 'none' });
    (badColor.ctx as { colorView?: GPUTextureView }).colorView = undefined;
    pass.encode(badColor.ctx);
    expect(writeBuffer).not.toHaveBeenCalled();
    expect(pass.lastSkipReason).toBe('uninitialized');

    // Standalone pass applies 5-arg dynres viewport/scissor.
    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const dl = makeFrameCtx(makeView(), {
      width: 1920,
      height: 1080,
      internalWidth: 960,
      internalHeight: 540,
      sharedMode: 'none',
    });
    dl.ctx.encoder = {
      beginRenderPass: vi.fn(() => ({
        setViewport,
        setScissorRect,
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: dl.draw,
        end: vi.fn(),
      })),
    } as unknown as GPUCommandEncoder;
    pass.encode(dl.ctx);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(dl.draw).toHaveBeenCalledWith(6, pass.lastPatchCount);

    // Post-destroy encode skips without writing buffers.
    writeBuffer.mockClear();
    pass.destroy();
    pass.encode(dl.ctx);
    expect(writeBuffer).not.toHaveBeenCalled();
    expect(pass.lastSkipReason).toBe('uninitialized');
  });
});
