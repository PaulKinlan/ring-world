// Node unit tests for gliding subsurface shallow-lagoon manta rays & reef schools
// (`?flags=lagoon-manta`, order 368 = PASS_ORDER.clouds + 58).
import { emptyViewState, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  buildLagoonMantaShaderWgsl,
  createLagoonMantaPass,
  deviceHasShaderF16,
  flag,
  LAGOON_MANTA_HDR_CAP,
  LAGOON_MANTA_SHADER_F16_WGSL,
  LAGOON_MANTA_SHADER_WGSL,
  LagoonMantaPass,
} from './pass.ts';
import {
  computeLagoonDaylight,
  createLagoonMantaScratch,
  isLagoonMantaFrozenBiome,
  isLagoonMantaInOneillWindow,
  isLagoonMantaPosInOneillWindow,
  LAGOON_MANTA_FLAG,
  LAGOON_MANTA_FROZEN_TIME_S,
  LAGOON_MANTA_INSTANCE_FLOATS,
  LAGOON_MANTA_MAX_INSTANCES,
  LAGOON_MANTA_PASS_ORDER,
  lagoonMantaOneillBandPairCount,
  lagoonMantaSkipReason,
  packLagoonMantaInto,
} from './placement.ts';

function stripWgslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** Shallow turquoise coral-atoll lagoon shelf dipping smoothly between -3.5 m and -11 m. */
function shallowLagoonSampler(_ring: RingSpec, _absS: number, u: number): number {
  return -5.5 - 2.5 * Math.sin(u * 0.008);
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

function createMockDevice(hasF16 = false) {
  const writeBuffer = vi.fn();
  const draw = vi.fn();
  const setViewport = vi.fn();
  const setScissorRect = vi.fn();
  const setPipeline = vi.fn();
  const setBindGroup = vi.fn();
  const end = vi.fn();
  const beginRenderPass = vi.fn(() => ({
    setViewport,
    setScissorRect,
    setPipeline,
    setBindGroup,
    draw,
    end,
  }));
  const destroy = vi.fn();

  const device = {
    features: new Set(hasF16 ? ['shader-f16'] : []),
    createShaderModule: vi.fn(() => ({})),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createRenderPipelineAsync: vi.fn(async () => ({})),
    createRenderPipeline: vi.fn(() => ({})),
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
  };
}

describe('LagoonMantaPass (Node)', () => {
  it('exports auto-discovery metadata, clean f16/f32 WGSL, and strict biome/night/altitude skip gating', () => {
    const ring = debugRing();
    expect(flag).toBe(LAGOON_MANTA_FLAG);
    expect(flag).toBe('lagoon-manta');
    expect(LAGOON_MANTA_PASS_ORDER).toBe(PASS_ORDER.clouds + 58);
    expect(LAGOON_MANTA_PASS_ORDER).toBe(368);

    const wgsl32 = LAGOON_MANTA_SHADER_WGSL;
    const wgsl16 = LAGOON_MANTA_SHADER_F16_WGSL;
    const stripped32 = stripWgslComments(wgsl32);
    const stripped16 = stripWgslComments(wgsl16);
    expect(wgsl16).toBe(buildLagoonMantaShaderWgsl(true));
    expect(LAGOON_MANTA_HDR_CAP).toBe(0.45);
    expect(wgsl32).not.toContain('enable f16;');
    expect(wgsl16).toContain('enable f16;');
    expect(wgsl32).toContain('cylinderCamRelPos');
    expect(stripped32).not.toContain('discard;');
    expect(stripped16).not.toContain('discard;');
    expect(stripped32).toContain('LM_HDR_CAP');
    expect(stripped32).toContain('clampLagoonMantaHdr');
    expect(stripped16).toContain('clampLagoonMantaHdr');
    expect(wgsl32).toContain('sqrt(minD2)');
    expect(wgsl32).not.toMatch(/\bpow\s*\(/);
    expect(wgsl32).not.toMatch(/\b(fwidth|dpdx|dpdy)\s*\(/);
    expect(wgsl16).not.toMatch(/\bpow\s*\(/);
    expect(deviceHasShaderF16(createMockDevice(true).device)).toBe(true);
    expect(deviceHasShaderF16(createMockDevice(false).device)).toBe(false);

    expect(computeLagoonDaylight(0.02, 1.0)).toBe(0);
    expect(computeLagoonDaylight(0.45, 0.0)).toBe(0);
    expect(computeLagoonDaylight(0.45, 1.0)).toBeCloseTo(1.0, 5);

    expect(isLagoonMantaFrozenBiome(ring)).toBe(false);
    expect(isLagoonMantaFrozenBiome({ ...ring, generator: 'glacial-icecap-v1' })).toBe(true);
    expect(isLagoonMantaFrozenBiome({ ...ring, generator: '  Glacial-Icecap-V1 ' })).toBe(true);
    expect(isLagoonMantaFrozenBiome({ ...ring, star: { ...ring.star, luminositySun: 0.15 } })).toBe(
      true,
    );

    expect(lagoonMantaSkipReason(ring, 30, 0.5, 1.0, false)).toBe('inactive');
    expect(lagoonMantaSkipReason(ring, 30, -0.1, 0.0, true)).toBe('night');
    expect(
      lagoonMantaSkipReason({ ...ring, generator: 'glacial-icecap-v1' }, 30, 0.5, 1.0, true),
    ).toBe('frozen-biome');
    expect(lagoonMantaSkipReason(ring, 1300, 0.5, 1.0, true)).toBe('high-altitude');
    expect(
      lagoonMantaSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        30,
        0.5,
        1.0,
        true,
      ),
    ).toBe('airless');
    expect(
      lagoonMantaSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: Number.NaN } },
        30,
        0.5,
        1.0,
        true,
      ),
    ).toBe('airless');
    expect(lagoonMantaSkipReason({ ...ring, condition: 'wrecked' }, 30, 0.5, 1.0, true)).toBe(
      'wrecked',
    );
    expect(lagoonMantaSkipReason({ ...ring, oceanFraction: 0 }, 30, 0.5, 1.0, true)).toBe(
      'no-lagoon',
    );
    expect(lagoonMantaSkipReason({ ...ring, oceanFraction: Number.NaN }, 30, 0.5, 1.0, true)).toBe(
      'no-lagoon',
    );
    expect(lagoonMantaSkipReason(ring, 30, 0.5, 1.0, true)).toBe('none');
  });

  it('packs deterministic wrap-safe shallow-lagoon mantas & reef schools with 0-probe warm cache and rejects deep sea / dry land', () => {
    const ring: RingSpec = { ...debugRing(), generator: 'coral-atoll-v1' };
    const C = ring.circumferenceM;
    const scratch = createLagoonMantaScratch();

    let probes = 0;
    const countedLagoon = (r: RingSpec, s: number, u: number) => {
      probes++;
      return shallowLagoonSampler(r, s, u);
    };

    const cold = packLagoonMantaInto(ring, C - 12, 0, 25, 128, countedLagoon, scratch);
    expect(cold.cacheHit).toBe(false);
    expect(cold.visibleCount).toBeGreaterThan(25);
    expect(probes).toBeGreaterThan(0);

    const snapA = Array.from(
      scratch.packed.slice(0, cold.visibleCount * LAGOON_MANTA_INSTANCE_FLOATS),
    );

    // Warm frame in same cell -> EXACT 0 height probes & bit-identical floats
    const probesAfterCold = probes;
    const warm = packLagoonMantaInto(ring, C - 12, 0, 25, 128, countedLagoon, scratch);
    expect(warm.cacheHit).toBe(true);
    expect(warm.visibleCount).toBe(cold.visibleCount);
    expect(probes).toBe(probesAfterCold);
    expect(
      Array.from(scratch.packed.slice(0, warm.visibleCount * LAGOON_MANTA_INSTANCE_FLOATS)),
    ).toEqual(snapA);

    // Both winged mantas (kind 0) and companion reef schools (kind 1) spawn cleanly
    let mantas = 0;
    let schools = 0;
    for (let i = 0; i < warm.visibleCount; i++) {
      const k = scratch.packed[i * LAGOON_MANTA_INSTANCE_FLOATS + 8];
      if (k === 0) mantas++;
      else if (k === 1) schools++;
    }
    expect(mantas).toBeGreaterThan(10);
    expect(schools).toBeGreaterThan(5);

    // Deep open ocean (-40 m) and dry land (+5 m) -> exact 0 instances
    expect(packLagoonMantaInto(ring, 1000, 0, 25, 128, () => -40, scratch).visibleCount).toBe(0);
    expect(packLagoonMantaInto(ring, 1000, 0, 25, 128, () => 5, scratch).visibleCount).toBe(0);
    expect(packLagoonMantaInto(ring, 1000, 0, 25, 128, () => -0.5, scratch).visibleCount).toBe(0);
  });

  it('strictly excludes O’Neill Option B glass window strips for even (6), odd (3), and defaulted capped oneill-banded-v1 rings while keeping Option A & open rings active', () => {
    for (const bands of [6, 3]) {
      const cyl = bandedCylinder(bands);
      const C = cyl.circumferenceM;
      const landCenterS = C / 12;
      const windowCenterS = (3 * C) / 12;

      expect(lagoonMantaOneillBandPairCount(cyl)).toBe(3);
      expect(isLagoonMantaInOneillWindow(cyl, landCenterS)).toBe(false);
      expect(isLagoonMantaInOneillWindow(cyl, windowCenterS)).toBe(true);
      expect(isLagoonMantaPosInOneillWindow(cyl, { ts0: 0, s: windowCenterS })).toBe(true);
      expect(isLagoonMantaPosInOneillWindow(cyl, { ts0: 0, s: landCenterS })).toBe(false);

      const scratch = createLagoonMantaScratch();
      const landPack = packLagoonMantaInto(
        cyl,
        landCenterS,
        0,
        25,
        LAGOON_MANTA_MAX_INSTANCES,
        shallowLagoonSampler,
        scratch,
      );
      expect(landPack.visibleCount).toBeGreaterThan(20);

      const winPack = packLagoonMantaInto(
        cyl,
        windowCenterS,
        0,
        25,
        LAGOON_MANTA_MAX_INSTANCES,
        shallowLagoonSampler,
        scratch,
      );
      expect(winPack.visibleCount).toBe(0);
    }

    // Defaulted Option B (`ends: 'caps'`, `generator: 'oneill-banded-v1'`, omitted `bands`) -> 3 pairs!
    const { bands: _omitted, ...baseNoBands } = bandedCylinder(6);
    const defaultedOptionB: RingSpec = { ...baseNoBands, generator: '  Oneill-Banded-V1 ' };
    const optionA: RingSpec = { ...baseNoBands, bands: 1, generator: 'oneill-banded-v1' };
    const openRing: RingSpec = { ...baseNoBands, ends: 'rim', generator: 'oneill-banded-v1' };
    const C = defaultedOptionB.circumferenceM;
    const windowCenterS = (3 * C) / 12;

    expect(lagoonMantaOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(lagoonMantaOneillBandPairCount(optionA)).toBe(0);
    expect(lagoonMantaOneillBandPairCount(openRing)).toBe(0);
    expect(isLagoonMantaInOneillWindow(defaultedOptionB, windowCenterS)).toBe(true);
    expect(isLagoonMantaInOneillWindow(optionA, windowCenterS)).toBe(false);
    expect(isLagoonMantaInOneillWindow(openRing, windowCenterS)).toBe(false);

    // Switching Option A -> defaulted Option B must invalidate the cell cache immediately!
    const sharedScratch = createLagoonMantaScratch();
    const optAPack = packLagoonMantaInto(
      optionA,
      windowCenterS,
      0,
      25,
      LAGOON_MANTA_MAX_INSTANCES,
      shallowLagoonSampler,
      sharedScratch,
    );
    expect(optAPack.visibleCount).toBeGreaterThan(20);
    const defOptBPack = packLagoonMantaInto(
      defaultedOptionB,
      windowCenterS,
      0,
      25,
      LAGOON_MANTA_MAX_INSTANCES,
      shallowLagoonSampler,
      sharedScratch,
    );
    expect(defOptBPack.cacheHit).toBe(false);
    expect(defOptBPack.visibleCount).toBe(0);
  });

  it('coalesces into sharedColorPass with HiFi-TAA internal viewport, skips night/frozen-biome, freezes reducedMotion, and meets CPU budget', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'coral-atoll-v1' };
    const mock = createMockDevice(true);
    const pass = new LagoonMantaPass();
    pass.setHeightSampler(shallowLagoonSampler);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.62 });
    await pass.init(mock.device, ring);

    const frameUniforms = {} as GPUBuffer;
    const view = emptyViewState();
    view.ts0 = 0;
    view.s = 1200;
    view.u = 0;
    view.h = 30;
    view.timeS = 12.0;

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
      timeS: 12.0,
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
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(mock.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(mock.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(mock.draw).toHaveBeenCalledWith(6, pass.stats.lastVisibleCount, 0, 0);
    expect(mock.beginRenderPass).not.toHaveBeenCalled();

    // Standalone depthless fallback applies 5-arg applySharedColorViewport and reuses #passDesc.
    mock.setViewport.mockClear();
    mock.setScissorRect.mockClear();
    mock.draw.mockClear();
    pass.encode({ ...ctx, sharedColorPass: undefined } as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(mock.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(mock.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(mock.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(mock.end).toHaveBeenCalledTimes(1);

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
    pass.encode({
      ...ctx,
      sharedColorPass: undefined,
      colorView: undefined,
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(mock.writeBuffer).not.toHaveBeenCalled();

    // glacial-icecap-v1 -> exact 0 draws!
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.62 });
    pass.encode({ ...ctx, ring: { ...ring, generator: 'glacial-icecap-v1' } });
    expect(pass.stats.lastSkippedReason).toBe('frozen-biome');
    expect(pass.stats.lastDrawCalls).toBe(0);

    // Reduced motion freezes simT to exact Math.fround(LAGOON_MANTA_FROZEN_TIME_S) and deduplicates steady-state uploads to 0 bytes across +40 s
    pass.setReducedMotion(true);
    const paramSnapshots: number[] = [];
    const hdrCapSnapshots: number[] = [];
    mock.writeBuffer.mockClear();
    mock.writeBuffer.mockImplementation(
      (_buf, _off, data: ArrayBuffer, byteOffset: number, len: number) => {
        if (len === 32) {
          const view32 = new Float32Array(data, byteOffset, 4);
          paramSnapshots.push(view32[0] ?? -1);
          hdrCapSnapshots.push(view32[3] ?? -1);
        }
      },
    );
    pass.encode({ ...ctx, timeS: 4.0 });
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    expect(pass.stats.lastUsedF16).toBe(true);
    pass.encode({ ...ctx, timeS: 44.0 });
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(paramSnapshots).toEqual([Math.fround(LAGOON_MANTA_FROZEN_TIME_S)]);
    expect(hdrCapSnapshots).toEqual([Math.fround(LAGOON_MANTA_HDR_CAP)]);

    // Read-only depth sharedColorPass without standalone colorView/depthView/encoder still coalesces!
    mock.draw.mockClear();
    pass.encode({
      ...ctx,
      colorView: undefined,
      depthView: undefined,
      encoder: undefined,
      sharedColorPass: {
        encoder: sharedEncoder,
        hasDepth: false,
        hasReadOnlyDepth: true,
      },
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(mock.draw).toHaveBeenCalledTimes(1);

    // Options-capable factory + createRenderPipelineAsync .catch sync fallback
    const fallbackMock = createMockDevice(false);
    (
      fallbackMock.device.createRenderPipelineAsync as ReturnType<typeof vi.fn>
    ).mockRejectedValueOnce(new Error('async pipeline unavailable'));
    const fallbackPass = createLagoonMantaPass({
      reducedMotion: true,
      heightSampler: shallowLagoonSampler,
      debugOverride: { sunVisible: 1.0, sunDirZ: 0.62 },
    });
    await fallbackPass.init(fallbackMock.device, ring);
    expect(fallbackPass.stats.lastUsedF16).toBe(false);
    fallbackPass.destroy();
    expect(fallbackPass.stats.lastUsedF16).toBe(false);
    expect(fallbackPass.stats.lastUploadedBytes).toBe(0);

    // Warm-frame CPU pack budget (real budget < 0.15 ms; 10x CI cap = 1.5 ms)
    const scratch = createLagoonMantaScratch();
    packLagoonMantaInto(ring, 1200, 0, 30, 128, shallowLagoonSampler, scratch);
    const bench = await measureBudget(() => {
      packLagoonMantaInto(ring, 1200.25, 0, 30, 128, shallowLagoonSampler, scratch);
    });
    console.log(
      `[lagoon-manta] CPU warm pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(1.5);

    pass.destroy();
  });
});
