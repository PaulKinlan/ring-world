// Node unit tests for nocturnal bioluminescent shoreline & shallow-reef phosphorescence
// (`?flags=sea-phosphor`, order 309 = PASS_ORDER.atmosphere + 9).
import { emptyViewState, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  buildSeaPhosphorShaderWgsl,
  flag,
  SEA_PHOSPHOR_HDR_CAP,
  SEA_PHOSPHOR_SHADER_WGSL,
  SeaPhosphorPass,
} from './pass.ts';
import {
  computePhosphorNightGain,
  createSeaPhosphorScratch,
  isSeaPhosphorInOneillWindow,
  packSeaPhosphorInto,
  SEA_PHOSPHOR_FLAG,
  SEA_PHOSPHOR_FROZEN_TIME_S,
  SEA_PHOSPHOR_INSTANCE_FLOATS,
  SEA_PHOSPHOR_MAX_INSTANCES,
  SEA_PHOSPHOR_PASS_ORDER,
  seaPhosphorSkipReason,
} from './placement.ts';

function gentleCoastlineSampler(_ring: RingSpec, _absS: number, u: number): number {
  // Smooth coastal shelf dipping from +2 m at u = -40 m down to -12 m at u = +240 m (slope = 0.05)
  return -0.05 * u;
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

describe('SeaPhosphorPass (Node)', () => {
  it('exports auto-discovery metadata, clean f16/f32 WGSL, and exact nocturnal/daylight gating', () => {
    const ring = debugRing();
    expect(flag).toBe(SEA_PHOSPHOR_FLAG);
    expect(flag).toBe('sea-phosphor');
    expect(SEA_PHOSPHOR_PASS_ORDER).toBe(PASS_ORDER.atmosphere + 9);
    expect(SEA_PHOSPHOR_PASS_ORDER).toBe(309);
    expect(SEA_PHOSPHOR_HDR_CAP).toBeLessThanOrEqual(0.42);

    // WGSL hygiene: zero pow(), zero derivatives, clean f16 & f32 composition.
    const wgsl32 = SEA_PHOSPHOR_SHADER_WGSL;
    const wgsl16 = buildSeaPhosphorShaderWgsl(true);
    expect(wgsl32).not.toContain('enable f16;');
    expect(wgsl16).toContain('enable f16;');
    expect(wgsl32).toContain('cylinderCamRelPos');
    expect(wgsl32).not.toMatch(/\bpow\s*\(/);
    expect(wgsl32).not.toMatch(/\b(fwidth|dpdx|dpdy)\s*\(/);
    expect(wgsl16).not.toMatch(/\bpow\s*\(/);

    // Nocturnal gain: strict 0 in bright daylight (sunElev >= 0.08 rad), strong at twilight/night/eclipse.
    expect(computePhosphorNightGain(0.08, 1.0)).toBe(0);
    expect(computePhosphorNightGain(0.45, 1.0)).toBe(0);
    expect(computePhosphorNightGain(0.02, 1.0)).toBeGreaterThan(0.2);
    expect(computePhosphorNightGain(-0.1, 1.0)).toBeCloseTo(1.0, 5);
    expect(computePhosphorNightGain(0.45, 0.0)).toBeCloseTo(1.0, 5);

    // Fast-skip checks
    expect(seaPhosphorSkipReason(ring, 20, -0.2, 0, false)).toBe('inactive');
    expect(seaPhosphorSkipReason(ring, 20, 0.35, 1.0, true)).toBe('daylight');
    expect(seaPhosphorSkipReason(ring, 1500, -0.2, 0, true)).toBe('high-altitude');
    expect(
      seaPhosphorSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        20,
        -0.2,
        0,
        true,
      ),
    ).toBe('airless');
    expect(seaPhosphorSkipReason({ ...ring, condition: 'wrecked' }, 20, -0.2, 0, true)).toBe(
      'wrecked',
    );
    expect(seaPhosphorSkipReason({ ...ring, oceanFraction: 0 }, 20, -0.2, 0, true)).toBe(
      'no-shoreline',
    );
    expect(seaPhosphorSkipReason(ring, 20, -0.2, 0, true)).toBe('none');
  });

  it('packs deterministic wrap-safe shoreline & shallow-reef anchors with 0-probe warm cache and steep-cliff rejection', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const scratch = createSeaPhosphorScratch();

    let probes = 0;
    const countedCoast = (r: RingSpec, s: number, u: number) => {
      probes++;
      return gentleCoastlineSampler(r, s, u);
    };

    // Cold frame across s = 0 / C wrap seam populates cache cleanly
    const cold = packSeaPhosphorInto(ring, C - 12, 40, 25, 120, countedCoast, scratch);
    expect(cold).toBe(scratch.result);
    const coldVisibleCount = cold.visibleCount;
    expect(cold.cacheHit).toBe(false);
    expect(coldVisibleCount).toBeGreaterThan(20);
    expect(probes).toBeGreaterThan(0);

    // Snapshot packed floats for determinism check across wrap seam
    const snapA = Array.from(
      scratch.packed.slice(0, coldVisibleCount * SEA_PHOSPHOR_INSTANCE_FLOATS),
    );

    // Warm frame at same camera cell -> EXACT 0 height probes & cacheHit === true!
    const probesAfterCold = probes;
    const warm = packSeaPhosphorInto(ring, C - 12, 40, 25, 120, countedCoast, scratch);
    expect(warm).toBe(scratch.result);
    expect(warm.cacheHit).toBe(true);
    expect(warm.visibleCount).toBe(coldVisibleCount);
    expect(probes).toBe(probesAfterCold);

    // Identical camera position produces bit-identical packed floats
    const snapB = Array.from(
      scratch.packed.slice(0, warm.visibleCount * SEA_PHOSPHOR_INSTANCE_FLOATS),
    );
    expect(snapB).toEqual(snapA);

    // Both kinds (0 = surf ribbon, 1 = shallow reef bloom) present along sloped shelf
    let surfCount = 0;
    let reefCount = 0;
    for (let i = 0; i < warm.visibleCount; i++) {
      const k = scratch.packed[i * SEA_PHOSPHOR_INSTANCE_FLOATS + 8];
      if (k === 0) surfCount++;
      else if (k === 1) reefCount++;
    }
    expect(surfCount).toBeGreaterThan(5);
    expect(reefCount).toBeGreaterThan(5);

    // Deep open ocean (-50 m), high inland (+40 m), and sheer cliff walls (slope > 0.65) -> exact 0 patches
    const deepOnly = packSeaPhosphorInto(ring, 1000, 0, 25, 120, () => -50, scratch);
    expect(deepOnly.visibleCount).toBe(0);

    const inlandOnly = packSeaPhosphorInto(ring, 1000, 0, 25, 120, () => 40, scratch);
    expect(inlandOnly.visibleCount).toBe(0);

    const sheerCliff = packSeaPhosphorInto(
      ring,
      1000,
      0,
      25,
      120,
      (_r, _s, u) => -1.5 * u, // slope = 1.5 > 0.65
      scratch,
    );
    expect(sheerCliff.visibleCount).toBe(0);
  });

  it('strictly excludes O’Neill Option B glass window strips for both even (6) and odd (3) band counts', () => {
    for (const bands of [6, 3]) {
      const cyl = bandedCylinder(bands);
      const C = cyl.circumferenceM;
      const landCenterS = C / 12;
      const windowCenterS = (3 * C) / 12;

      expect(isSeaPhosphorInOneillWindow(cyl, landCenterS)).toBe(false);
      expect(isSeaPhosphorInOneillWindow(cyl, windowCenterS)).toBe(true);

      const scratch = createSeaPhosphorScratch();
      const landPack = packSeaPhosphorInto(
        cyl,
        landCenterS,
        40,
        25,
        SEA_PHOSPHOR_MAX_INSTANCES,
        gentleCoastlineSampler,
        scratch,
      );
      expect(landPack.visibleCount).toBeGreaterThan(20);

      const winPack = packSeaPhosphorInto(
        cyl,
        windowCenterS,
        40,
        25,
        SEA_PHOSPHOR_MAX_INSTANCES,
        gentleCoastlineSampler,
        scratch,
      );
      expect(winPack.visibleCount).toBe(0);
    }
  });

  it('coalesces into sharedColorPass with HiFi-TAA internal viewport, freezes reducedMotion, and meets CPU budget', async () => {
    const ring = debugRing();
    const mock = createMockDevice(true);
    const pass = new SeaPhosphorPass();
    pass.setHeightSampler(gentleCoastlineSampler);
    pass.setDebugOverride({ sunVisible: 0.0, sunDirZ: -0.35, archlight: 0.25 });
    await pass.init(mock.device, ring);

    const frameUniforms = {} as GPUBuffer;
    const view = emptyViewState();
    view.ts0 = 0;
    view.s = 1200;
    view.u = 40;
    view.h = 30;
    view.timeS = 11.5;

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
      origin: { absS: 1200, u: 40, h: 0 },
      ring,
      timeS: 11.5,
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

    // Bright daylight -> exact 0 draws, 0 writeBuffer calls!
    mock.draw.mockClear();
    mock.writeBuffer.mockClear();
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.45 });
    pass.encode(ctx);
    expect(pass.stats.lastSkippedReason).toBe('daylight');
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(mock.draw).not.toHaveBeenCalled();
    expect(mock.writeBuffer).not.toHaveBeenCalled();

    // Reduced motion freezes simT to exact SEA_PHOSPHOR_FROZEN_TIME_S across +40 s
    pass.setDebugOverride({ sunVisible: 0.0, sunDirZ: -0.35 });
    pass.setReducedMotion(true);
    const paramSnapshots: number[] = [];
    mock.writeBuffer.mockImplementation(
      (_buf, _off, data: ArrayBuffer, byteOffset: number, len: number) => {
        if (len === 32) {
          paramSnapshots.push(new Float32Array(data, byteOffset, 1)[0] ?? -1);
        }
      },
    );
    pass.encode({ ...ctx, timeS: 5.0 });
    pass.encode({ ...ctx, timeS: 45.0 });
    expect(paramSnapshots).toEqual([
      Math.fround(SEA_PHOSPHOR_FROZEN_TIME_S),
      Math.fround(SEA_PHOSPHOR_FROZEN_TIME_S),
    ]);

    // Standalone fallback (no sharedColorPass) applies HiFi-TAA viewport, reuses passDesc, and closes pass in try/finally
    pass.setReducedMotion(false);
    mock.setViewport.mockClear();
    mock.setScissorRect.mockClear();
    mock.beginRenderPass.mockClear();
    mock.end.mockClear();
    mock.draw.mockClear();
    paramSnapshots.length = 0;
    const standaloneCtx: HifiFrameContext = {
      ...ctx,
      sharedColorPass: undefined,
      timeS: Number.NaN,
    };
    pass.encode(standaloneCtx);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(mock.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(mock.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(mock.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(mock.end).toHaveBeenCalledTimes(1);
    // Non-finite ctx.timeS safely clamps to 0 via safeTimeS
    expect(paramSnapshots).toEqual([0]);

    // Even if draw throws inside standalone fallback, pass.end() is still called in try/finally
    mock.end.mockClear();
    mock.draw.mockImplementationOnce(() => {
      throw new Error('synthetic draw failure');
    });
    expect(() => pass.encode(standaloneCtx)).toThrow('synthetic draw failure');
    expect(mock.end).toHaveBeenCalledTimes(1);

    // Warm-frame CPU pack budget (real budget < 0.15 ms; 10x CI cap = 1.5 ms)
    const scratch = createSeaPhosphorScratch();
    packSeaPhosphorInto(ring, 1200, 40, 30, 160, gentleCoastlineSampler, scratch);
    const bench = await measureBudget(() => {
      packSeaPhosphorInto(ring, 1200.25, 40, 30, 160, gentleCoastlineSampler, scratch);
    });
    console.log(
      `[sea-phosphor] CPU warm pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(1.5);

    pass.destroy();
  });

  it('guards null context fields and missing beginRenderPass cleanly, coalesces on read-only depth, and cleans stats on destroy()', async () => {
    const ring = debugRing();
    const mock = createMockDevice(false);
    const pass = new SeaPhosphorPass();
    pass.setHeightSampler(gentleCoastlineSampler);
    pass.setDebugOverride({ sunVisible: 0.0, sunDirZ: -0.35, archlight: 0.22 });
    await pass.init(mock.device, ring);

    // binding 0 (frame) only needs vertex stage visibility.
    const bglArg = (mock.device.createBindGroupLayout as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as {
      entries: Array<{ binding: number; visibility: number }>;
    };
    expect(bglArg.entries.find((e) => e.binding === 0)?.visibility).toBe(0x1);

    const view = { ...emptyViewState(), s: 1200, u: 30, h: 24, yaw: 0, pitch: -0.2, fovRad: 1.0 };
    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    // Missing frameUniforms or missing view should safely return without throwing or writing buffers.
    pass.encode({
      width: 1280,
      height: 720,
      timeS: 10,
      ring,
      view: undefined as unknown as HifiFrameContext['view'],
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      encoder: { beginRenderPass: mock.beginRenderPass } as unknown as GPUCommandEncoder,
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(mock.writeBuffer).not.toHaveBeenCalled();

    pass.encode({
      width: 1280,
      height: 720,
      timeS: 10,
      ring,
      view,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: undefined as unknown as GPUBuffer,
      encoder: { beginRenderPass: mock.beginRenderPass } as unknown as GPUCommandEncoder,
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(mock.writeBuffer).not.toHaveBeenCalled();

    // Missing beginRenderPass without shared pass returns without buffer writes.
    pass.encode({
      width: 1280,
      height: 720,
      timeS: 10,
      ring,
      view,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      encoder: {} as unknown as GPUCommandEncoder,
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(mock.writeBuffer).not.toHaveBeenCalled();

    // Read-only depth shared pass coalesces cleanly.
    pass.encode({
      width: 1280,
      height: 720,
      timeS: 10,
      ring,
      view,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      encoder: {} as unknown as GPUCommandEncoder,
      targets: { internalWidth: 800, internalHeight: 450 },
      sharedColorPass: { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(sharedEnc.setViewport).toHaveBeenCalledWith(0, 0, 800, 450, 0, 1);

    pass.destroy();
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastVisibleCount).toBe(0);
    expect(pass.stats.lastCoalesced).toBe(false);
  });
});
