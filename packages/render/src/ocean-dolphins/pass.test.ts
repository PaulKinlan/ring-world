// Node unit tests for breaching coastal dolphin pods & sunlit silver splash arcs
// (`?flags=ocean-dolphins`, order 372 = PASS_ORDER.clouds + 62).
import { emptyViewState, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import defaultCreateOceanDolphinsPass, {
  buildOceanDolphinsShaderWgsl,
  createOceanDolphinsPass,
  deviceHasShaderF16,
  flag,
  OCEAN_DOLPHINS_HDR_CAP,
  OCEAN_DOLPHINS_SHADER_F16_WGSL,
  OCEAN_DOLPHINS_SHADER_WGSL,
  OceanDolphinsPass,
} from './pass.ts';
import {
  computeDolphinDaylight,
  createOceanDolphinsScratch,
  isOceanDolphinsFrozenBiome,
  isOceanDolphinsInOneillWindow,
  isOceanDolphinsPosInOneillWindow,
  OCEAN_DOLPHINS_FLAG,
  OCEAN_DOLPHINS_FROZEN_TIME_S,
  OCEAN_DOLPHINS_INSTANCE_FLOATS,
  OCEAN_DOLPHINS_MAX_INSTANCES,
  OCEAN_DOLPHINS_PASS_ORDER,
  oceanDolphinsOneillBandPairCount,
  oceanDolphinsSkipReason,
  packOceanDolphinsInto,
} from './placement.ts';

/** Coastal bay bathymetry cleanly inside [-45, -4] m. */
function coastalBaySampler(_ring: RingSpec, _absS: number, u: number): number {
  return -18.0 - 8.0 * Math.sin(u * 0.004);
}

function bandedCylinder(bands: number): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands,
  };
}

function defaultedOptionBCylinder(): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    generator: 'oneill-banded-v1',
  };
}

function stripWgslComments(wgsl: string): string {
  return wgsl.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function createMockDevice(
  hasF16 = false,
  opts?: { rejectAsyncPipeline?: boolean; throwOnEnd?: boolean },
) {
  const writeBuffer = vi.fn();
  const draw = vi.fn();
  const setViewport = vi.fn();
  const setScissorRect = vi.fn();
  const setPipeline = vi.fn();
  const setBindGroup = vi.fn();
  const end = vi.fn(() => {
    if (opts?.throwOnEnd) throw new Error('simulated pass.end failure');
  });
  const beginRenderPass = vi.fn((_desc: GPURenderPassDescriptor) => ({
    setViewport,
    setScissorRect,
    setPipeline,
    setBindGroup,
    draw,
    end,
  }));
  const destroy = vi.fn();
  const createRenderPipeline = vi.fn(() => ({}));

  const device = {
    features: new Set(hasF16 ? ['shader-f16'] : []),
    createShaderModule: vi.fn(() => ({})),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createRenderPipeline,
    createRenderPipelineAsync: vi.fn(async () => {
      if (opts?.rejectAsyncPipeline) throw new Error('async pipeline rejected');
      return {};
    }),
    createBuffer: vi.fn(() => ({ destroy })),
    createBindGroup: vi.fn(() => ({})),
    queue: { writeBuffer },
  } as unknown as GPUDevice;

  return {
    device,
    writeBuffer,
    draw,
    setViewport,
    setScissorRect,
    setPipeline,
    setBindGroup,
    end,
    beginRenderPass,
    destroy,
    createRenderPipeline,
  };
}

describe('OceanDolphinsPass (Node)', () => {
  it('exports auto-discovery metadata, clean f16/f32 WGSL, and strict biome/night/altitude skip gating', () => {
    const ring = debugRing();
    expect(flag).toBe(OCEAN_DOLPHINS_FLAG);
    expect(flag).toBe('ocean-dolphins');
    expect(OCEAN_DOLPHINS_PASS_ORDER).toBe(PASS_ORDER.clouds + 62);
    expect(OCEAN_DOLPHINS_PASS_ORDER).toBe(372);
    expect(OCEAN_DOLPHINS_HDR_CAP).toBeLessThanOrEqual(0.42);

    const wgsl32 = OCEAN_DOLPHINS_SHADER_WGSL;
    const wgsl16 = OCEAN_DOLPHINS_SHADER_F16_WGSL;
    expect(wgsl16).toBe(buildOceanDolphinsShaderWgsl(true));
    expect(wgsl32).not.toContain('enable f16;');
    expect(wgsl16).toContain('enable f16;');
    expect(defaultCreateOceanDolphinsPass()).toBeInstanceOf(OceanDolphinsPass);
    const optPass = createOceanDolphinsPass({ enabled: false, reducedMotion: true });
    expect(optPass.enabled).toBe(false);
    expect(optPass.reducedMotion).toBe(true);
    expect(optPass.usingF16).toBe(false);

    for (const src of [wgsl32, wgsl16]) {
      const code = stripWgslComments(src);
      expect(code).toContain('cylinderCamRelPos');
      expect(code).toContain('OD_HDR_CAP');
      expect(code).toContain('clampOceanDolphinHdr(');
      expect(code).not.toMatch(/\bdiscard\s*;/);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(fwidth|dpdx|dpdy)\w*\s*\(/);
      expect(code).not.toContain('meta:');
      for (const m of code.matchAll(
        /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    expect(computeDolphinDaylight(0.02, 1.0)).toBe(0);
    expect(computeDolphinDaylight(0.45, 0.0)).toBe(0);
    expect(computeDolphinDaylight(0.45, 1.0)).toBeCloseTo(1.0, 5);

    expect(isOceanDolphinsFrozenBiome(ring)).toBe(false);
    expect(isOceanDolphinsFrozenBiome({ ...ring, generator: 'glacial-icecap-v1' })).toBe(true);
    expect(
      isOceanDolphinsFrozenBiome({ ...ring, star: { ...ring.star, luminositySun: 0.15 } }),
    ).toBe(true);

    expect(oceanDolphinsSkipReason(ring, 30, 0.5, 1.0, false)).toBe('inactive');
    expect(oceanDolphinsSkipReason(ring, 30, -0.1, 0.0, true)).toBe('night');
    expect(
      oceanDolphinsSkipReason({ ...ring, generator: 'glacial-icecap-v1' }, 30, 0.5, 1.0, true),
    ).toBe('frozen-biome');
    expect(oceanDolphinsSkipReason(ring, 950, 0.5, 1.0, true)).toBe('high-altitude');
    expect(
      oceanDolphinsSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        30,
        0.5,
        1.0,
        true,
      ),
    ).toBe('airless');
    expect(oceanDolphinsSkipReason({ ...ring, condition: 'wrecked' }, 30, 0.5, 1.0, true)).toBe(
      'wrecked',
    );
    expect(oceanDolphinsSkipReason({ ...ring, oceanFraction: 0 }, 30, 0.5, 1.0, true)).toBe(
      'no-bays',
    );
    expect(oceanDolphinsSkipReason(ring, 30, 0.5, 1.0, true)).toBe('none');
  });

  it('packs deterministic wrap-safe coastal dolphin pods with 0-probe warm cache and rejects mudflats, land & abyss', () => {
    const ring: RingSpec = { ...debugRing(), generator: 'archipelago-v1' };
    const C = ring.circumferenceM;
    const scratch = createOceanDolphinsScratch();

    let probes = 0;
    const countedBay = (r: RingSpec, s: number, u: number) => {
      probes++;
      return coastalBaySampler(r, s, u);
    };

    const cold = packOceanDolphinsInto(ring, C - 20, 0, 128, countedBay, scratch);
    expect(cold.cacheHit).toBe(false);
    expect(cold.visibleCount).toBeGreaterThan(24);
    expect(probes).toBeGreaterThan(0);

    const snapA = Array.from(
      scratch.packed.slice(0, cold.visibleCount * OCEAN_DOLPHINS_INSTANCE_FLOATS),
    );

    // Warm frame -> EXACT 0 height probes & bit-identical packed floats
    const probesAfterCold = probes;
    const warm = packOceanDolphinsInto(ring, C - 20, 0, 128, countedBay, scratch);
    expect(warm.cacheHit).toBe(true);
    expect(warm.visibleCount).toBe(cold.visibleCount);
    expect(probes).toBe(probesAfterCold);
    expect(
      Array.from(scratch.packed.slice(0, warm.visibleCount * OCEAN_DOLPHINS_INSTANCE_FLOATS)),
    ).toEqual(snapA);

    // Every dolphin arc height lies strictly in [2.4, 4.5] m
    for (let i = 0; i < warm.visibleCount; i++) {
      const arcH = scratch.packed[i * OCEAN_DOLPHINS_INSTANCE_FLOATS + 2] ?? 0;
      expect(arcH).toBeGreaterThanOrEqual(2.4);
      expect(arcH).toBeLessThanOrEqual(4.5);
    }

    // Shallow mudflat (-2 m), dry land (+5 m), and abyssal deep ocean (-80 m) -> exact 0 pods
    expect(packOceanDolphinsInto(ring, 1000, 0, 128, () => -2, scratch).visibleCount).toBe(0);
    expect(packOceanDolphinsInto(ring, 1000, 0, 128, () => 5, scratch).visibleCount).toBe(0);
    expect(packOceanDolphinsInto(ring, 1000, 0, 128, () => -80, scratch).visibleCount).toBe(0);
  });

  it('strictly excludes O’Neill Option B glass window strips for even (6), odd (3), and defaulted oneill-banded-v1 cylinders', () => {
    const defB = defaultedOptionBCylinder();
    const optA: RingSpec = { ...defB, generator: 'ring-v1', bands: undefined };
    expect(oceanDolphinsOneillBandPairCount(debugRing())).toBe(0);
    expect(oceanDolphinsOneillBandPairCount(optA)).toBe(0);
    expect(oceanDolphinsOneillBandPairCount(bandedCylinder(1))).toBe(0);
    expect(oceanDolphinsOneillBandPairCount(bandedCylinder(3))).toBe(3);
    expect(oceanDolphinsOneillBandPairCount(bandedCylinder(6))).toBe(3);
    expect(oceanDolphinsOneillBandPairCount(defB)).toBe(3);

    for (const cyl of [bandedCylinder(6), bandedCylinder(3), defB]) {
      const C = cyl.circumferenceM;
      const landCenterS = C / 12;
      const windowCenterS = (3 * C) / 12;

      expect(isOceanDolphinsInOneillWindow(cyl, landCenterS)).toBe(false);
      expect(isOceanDolphinsInOneillWindow(cyl, windowCenterS)).toBe(true);
      expect(
        isOceanDolphinsPosInOneillWindow(cyl, {
          ts0: 2,
          s: windowCenterS - 2 * TILE_BASE_M,
          u: 0,
          h: 0,
        }),
      ).toBe(true);

      const scratch = createOceanDolphinsScratch();
      const landPack = packOceanDolphinsInto(
        cyl,
        landCenterS,
        0,
        OCEAN_DOLPHINS_MAX_INSTANCES,
        coastalBaySampler,
        scratch,
      );
      expect(landPack.visibleCount).toBeGreaterThan(15);

      const winPack = packOceanDolphinsInto(
        cyl,
        windowCenterS,
        0,
        OCEAN_DOLPHINS_MAX_INSTANCES,
        coastalBaySampler,
        scratch,
      );
      expect(winPack.visibleCount).toBe(0);
    }

    // Switching Option A -> defaulted Option B at identical (s, u) invalidates cache cleanly
    const sharedScratch = createOceanDolphinsScratch();
    const winS = (3 * defB.circumferenceM) / 12;
    expect(
      packOceanDolphinsInto(
        optA,
        winS,
        0,
        OCEAN_DOLPHINS_MAX_INSTANCES,
        coastalBaySampler,
        sharedScratch,
      ).visibleCount,
    ).toBeGreaterThan(15);
    const transitioned = packOceanDolphinsInto(
      defB,
      winS,
      0,
      OCEAN_DOLPHINS_MAX_INSTANCES,
      coastalBaySampler,
      sharedScratch,
    );
    expect(transitioned.cacheHit).toBe(false);
    expect(transitioned.visibleCount).toBe(0);
  });

  it('coalesces into sharedColorPass with HiFi-TAA internal viewport, skips night/frozen-biome, freezes reducedMotion, and meets CPU budget', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'archipelago-v1' };
    const mock = createMockDevice(true);
    const pass = new OceanDolphinsPass();
    pass.setHeightSampler(coastalBaySampler);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.6 });
    await pass.init(mock.device, ring);

    const frameUniforms = {} as GPUBuffer;
    const view = emptyViewState();
    view.ts0 = 0;
    view.s = 1200;
    view.u = 0;
    view.h = 18;
    view.timeS = 11.2;

    const sharedEncoder = {
      setViewport: mock.setViewport,
      setScissorRect: mock.setScissorRect,
      setPipeline: mock.setPipeline,
      setBindGroup: mock.setBindGroup,
      draw: mock.draw,
    } as unknown as GPURenderPassEncoder;

    const ctx: HifiFrameContext = {
      device: mock.device,
      encoder: { beginRenderPass: mock.beginRenderPass } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms,
      view,
      origin: { absS: 1200, u: 0, h: 0 },
      ring,
      timeS: 11.2,
      quality: 'high',
      width: 1280,
      height: 720,
      sharedColorPass: {
        encoder: sharedEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
      targets: {
        internalWidth: 640,
        internalHeight: 360,
        outputWidth: 1280,
        outputHeight: 720,
        views: {},
        textures: {},
        requestDepthCopy() {},
      },
    };

    pass.encode(ctx);
    expect(pass.usingF16).toBe(true);
    expect(pass.stats.lastUsedF16).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(mock.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(mock.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(mock.draw).toHaveBeenCalledWith(6, pass.stats.lastVisibleCount, 0, 0);
    expect(mock.beginRenderPass).not.toHaveBeenCalled();

    // Standalone fallback (no sharedColorPass): applies HiFi-TAA internal viewport & reuses descriptor
    mock.setViewport.mockClear();
    mock.setScissorRect.mockClear();
    mock.draw.mockClear();
    mock.end.mockClear();
    const standaloneCtx: HifiFrameContext = {
      ...ctx,
      sharedColorPass: undefined,
    };
    pass.encode(standaloneCtx);
    pass.encode(standaloneCtx);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(mock.beginRenderPass).toHaveBeenCalledTimes(2);
    expect(mock.beginRenderPass.mock.calls[0]?.[0]).toBe(mock.beginRenderPass.mock.calls[1]?.[0]);
    expect(mock.setViewport).toHaveBeenNthCalledWith(1, 0, 0, 640, 360, 0, 1);
    expect(mock.setScissorRect).toHaveBeenNthCalledWith(1, 0, 0, 640, 360);
    expect(mock.end).toHaveBeenCalledTimes(2);

    // Night -> exact 0 draws, 0 writeBuffer calls!
    mock.draw.mockClear();
    mock.writeBuffer.mockClear();
    pass.setDebugOverride({ sunVisible: 0.0, sunDirZ: -0.25 });
    pass.encode(ctx);
    expect(pass.stats.lastSkippedReason).toBe('night');
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(mock.draw).not.toHaveBeenCalled();
    expect(mock.writeBuffer).not.toHaveBeenCalled();

    // Missing frameUniforms or standalone targets safely skip with 0 draws & 0 writeBuffer calls.
    pass.encode({ ...ctx, frameUniforms: undefined as unknown as GPUBuffer });
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(pass.stats.lastDrawCalls).toBe(0);
    pass.encode({ ...standaloneCtx, colorView: undefined as unknown as GPUTextureView });
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(mock.writeBuffer).not.toHaveBeenCalled();

    // glacial-icecap-v1 -> exact 0 draws!
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.6 });
    pass.encode({ ...ctx, ring: { ...ring, generator: 'glacial-icecap-v1' } });
    expect(pass.stats.lastSkippedReason).toBe('frozen-biome');
    expect(pass.stats.lastDrawCalls).toBe(0);

    // Reduced motion freezes simT to exact Math.fround(OCEAN_DOLPHINS_FROZEN_TIME_S) and skips redundant uploads (0 B on steady-state)
    pass.setReducedMotion(true);
    const paramSnapshots: number[] = [];
    mock.writeBuffer.mockClear();
    mock.writeBuffer.mockImplementation(
      (_buf, _off, data: ArrayBuffer, byteOffset: number, len: number) => {
        if (len === 32) {
          paramSnapshots.push(new Float32Array(data, byteOffset, 1)[0] ?? -1);
        }
      },
    );
    pass.encode({ ...ctx, timeS: 3.0 });
    expect(paramSnapshots).toEqual([Math.fround(OCEAN_DOLPHINS_FROZEN_TIME_S)]);
    mock.writeBuffer.mockClear();
    pass.encode({ ...ctx, timeS: 43.0 });
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(mock.writeBuffer).not.toHaveBeenCalled();

    // Warm-frame CPU pack budget (real budget < 0.15 ms; 10x CI cap = 1.5 ms)
    const scratch = createOceanDolphinsScratch();
    packOceanDolphinsInto(ring, 1200, 0, 128, coastalBaySampler, scratch);
    const bench = await measureBudget(() => {
      packOceanDolphinsInto(ring, 1200.25, 0, 128, coastalBaySampler, scratch);
    });
    console.log(
      `[ocean-dolphins] CPU warm pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(1.5);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.stats.lastUsedF16).toBe(false);
  });

  it('hardens async pipeline fallback, read-only depth coalescing, and standalone rp.end() throw cleanup', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'archipelago-v1' };
    const mock = createMockDevice(false, { rejectAsyncPipeline: true, throwOnEnd: true });
    expect(deviceHasShaderF16(mock.device)).toBe(false);
    expect(deviceHasShaderF16(null)).toBe(false);

    const pass = createOceanDolphinsPass({ heightSampler: coastalBaySampler });
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.6 });
    await pass.init(mock.device, ring);
    expect(mock.createRenderPipeline).toHaveBeenCalledTimes(1);
    expect(pass.usingF16).toBe(false);

    const view = emptyViewState();
    view.s = 1200;
    view.u = 0;
    view.h = 18;

    // 1. Standalone rp.end() throw still clears held color/depth views
    expect(() =>
      pass.encode({
        device: mock.device,
        encoder: { beginRenderPass: mock.beginRenderPass } as unknown as GPUCommandEncoder,
        colorView: { id: 'c' } as unknown as GPUTextureView,
        depthView: { id: 'd' } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view,
        origin: { absS: 1200, u: 0, h: 0 },
        ring,
        timeS: 11.2,
        quality: 'high',
        width: 1280,
        height: 720,
      }),
    ).toThrow('simulated pass.end failure');
    const desc = mock.beginRenderPass.mock.calls[0]?.[0];
    const colorAtt = Array.isArray(desc?.colorAttachments) ? desc.colorAttachments[0] : undefined;
    expect(colorAtt?.view).toBeUndefined();
    expect(desc?.depthStencilAttachment?.view).toBeUndefined();

    // 2. Read-only depth sharedColorPass coalesces cleanly without standalone views
    const roEncoder = {
      setViewport: mock.setViewport,
      setScissorRect: mock.setScissorRect,
      setPipeline: mock.setPipeline,
      setBindGroup: mock.setBindGroup,
      draw: mock.draw,
    } as unknown as GPURenderPassEncoder;
    mock.beginRenderPass.mockClear();
    pass.encode({
      device: mock.device,
      encoder: { beginRenderPass: mock.beginRenderPass } as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 1200, u: 0, h: 0 },
      ring,
      timeS: 11.2,
      quality: 'high',
      width: 1280,
      height: 720,
      sharedColorPass: {
        encoder: roEncoder,
        hasDepth: false,
        hasReadOnlyDepth: true,
      },
    } as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(mock.beginRenderPass).not.toHaveBeenCalled();

    pass.destroy();
  });
});
