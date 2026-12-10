// Node unit tests for wind-whipped coastal sea-cliff spray & surf spindrift plumes
// (`?flags=cliff-spray`, order 365 = PASS_ORDER.clouds + 55).
import { emptyViewState, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  buildCliffSprayShaderWgsl,
  CLIFF_SPRAY_HDR_CAP,
  CLIFF_SPRAY_SHADER_F16_WGSL,
  CLIFF_SPRAY_SHADER_WGSL,
  CliffSprayPass,
  flag,
} from './pass.ts';
import {
  CLIFF_SPRAY_FLAG,
  CLIFF_SPRAY_FROZEN_TIME_S,
  CLIFF_SPRAY_INSTANCE_FLOATS,
  CLIFF_SPRAY_MAX_INSTANCES,
  CLIFF_SPRAY_PASS_ORDER,
  cliffSprayOneillBandPairCount,
  cliffSpraySkipReason,
  createCliffSprayScratch,
  isCliffSprayInOneillWindow,
  packCliffSprayInto,
  wrapCliffSprayAbsS,
} from './placement.ts';

/** Steep sea-cliff rising out of ocean along u = 0 (`slope = 0.85 >= 0.38`, water for u < 0). */
function steepSeaCliffSampler(_ring: RingSpec, _absS: number, u: number): number {
  return 0.85 * (u - 32);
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

describe('CliffSprayPass (Node)', () => {
  it('exports auto-discovery metadata, clean f16/f32 WGSL, and strict fast-skip gating', () => {
    const ring = debugRing();
    expect(flag).toBe(CLIFF_SPRAY_FLAG);
    expect(flag).toBe('cliff-spray');
    expect(CLIFF_SPRAY_PASS_ORDER).toBe(PASS_ORDER.clouds + 55);
    expect(CLIFF_SPRAY_PASS_ORDER).toBe(365);
    expect(CLIFF_SPRAY_HDR_CAP).toBeLessThanOrEqual(0.36);

    const wgsl32 = CLIFF_SPRAY_SHADER_WGSL;
    const wgsl16 = buildCliffSprayShaderWgsl(true);
    expect(wgsl32).not.toContain('enable f16;');
    expect(wgsl16).toContain('enable f16;');
    expect(wgsl32).toContain('cylinderCamRelPos');
    expect(wgsl32).not.toContain('discard;');
    expect(wgsl16).not.toContain('discard;');
    expect(wgsl32).not.toMatch(/\bpow\s*\(/);
    expect(wgsl32).not.toMatch(/\b(fwidth|dpdx|dpdy)\s*\(/);
    expect(wgsl16).not.toMatch(/\bpow\s*\(/);

    expect(cliffSpraySkipReason(ring, 30, false)).toBe('inactive');
    expect(cliffSpraySkipReason(ring, 1500, true)).toBe('high-altitude');
    expect(
      cliffSpraySkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        30,
        true,
      ),
    ).toBe('airless');
    expect(cliffSpraySkipReason({ ...ring, condition: 'wrecked' }, 30, true)).toBe('wrecked');
    expect(cliffSpraySkipReason({ ...ring, oceanFraction: 0 }, 30, true)).toBe('no-sea-cliffs');
    expect(cliffSpraySkipReason(ring, 30, true)).toBe('none');
  });

  it('detects steep coastal sea-cliffs across s = 0 / C with 0-probe warm cache and rejects gentle beaches & inland cliffs', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const scratch = createCliffSprayScratch();

    let probes = 0;
    const countedCliff = (r: RingSpec, s: number, u: number) => {
      probes++;
      return steepSeaCliffSampler(r, s, u);
    };

    // Cold frame across wrap seam populates cache and reuses scratch.result without allocation
    const cold = packCliffSprayInto(ring, C - 16, 20, 128, countedCliff, scratch);
    expect(cold).toBe(scratch.result);
    expect(cold.cacheHit).toBe(false);
    expect(cold.visibleCount).toBeGreaterThan(15);
    expect(probes).toBeGreaterThan(0);

    const snapA = Array.from(
      scratch.packed.slice(0, cold.visibleCount * CLIFF_SPRAY_INSTANCE_FLOATS),
    );

    // Warm frame in same cell -> EXACT 0 height probes & identical output (same scratch.result identity)
    const probesAfterCold = probes;
    const warm = packCliffSprayInto(ring, C - 16, 20, 128, countedCliff, scratch);
    expect(warm).toBe(scratch.result);
    expect(warm.cacheHit).toBe(true);
    expect(warm.visibleCount).toBe(cold.visibleCount);
    expect(probes).toBe(probesAfterCold);
    expect(
      Array.from(scratch.packed.slice(0, warm.visibleCount * CLIFF_SPRAY_INSTANCE_FLOATS)),
    ).toEqual(snapA);

    // Every plume height lies cleanly in [8, 42] m
    for (let i = 0; i < warm.visibleCount; i++) {
      const hM = scratch.packed[i * CLIFF_SPRAY_INSTANCE_FLOATS + 3] ?? 0;
      expect(hM).toBeGreaterThanOrEqual(8);
      expect(hM).toBeLessThanOrEqual(42);
    }

    // Gentle sandy beach (slope = 0.08 < 0.38) -> exact 0 plumes
    const gentleBeach = packCliffSprayInto(ring, 1000, 20, 128, (_r, _s, u) => 0.08 * u, scratch);
    expect(gentleBeach.visibleCount).toBe(0);

    // High inland cliff far from sea level (h = 40 + 0.9 * u) -> exact 0 plumes
    const inlandCliff = packCliffSprayInto(
      ring,
      1000,
      20,
      128,
      (_r, _s, u) => 40 + 0.9 * Math.abs(u),
      scratch,
    );
    expect(inlandCliff.visibleCount).toBe(0);

    // Deep open ocean -> exact 0 plumes
    const openOcean = packCliffSprayInto(ring, 1000, 20, 128, () => -80, scratch);
    expect(openOcean.visibleCount).toBe(0);
  });

  it('strictly excludes O’Neill Option B glass window strips for both even (6) and odd (3) band counts', () => {
    for (const bands of [6, 3]) {
      const cyl = bandedCylinder(bands);
      const C = cyl.circumferenceM;
      const landCenterS = C / 12;
      const windowCenterS = (3 * C) / 12;

      expect(isCliffSprayInOneillWindow(cyl, landCenterS)).toBe(false);
      expect(isCliffSprayInOneillWindow(cyl, windowCenterS)).toBe(true);

      const scratch = createCliffSprayScratch();
      const landPack = packCliffSprayInto(
        cyl,
        landCenterS,
        20,
        CLIFF_SPRAY_MAX_INSTANCES,
        steepSeaCliffSampler,
        scratch,
      );
      expect(landPack.visibleCount).toBeGreaterThan(10);

      const winPack = packCliffSprayInto(
        cyl,
        windowCenterS,
        20,
        CLIFF_SPRAY_MAX_INSTANCES,
        steepSeaCliffSampler,
        scratch,
      );
      expect(winPack.visibleCount).toBe(0);
    }
  });

  it('coalesces into sharedColorPass with HiFi-TAA internal viewport, freezes reducedMotion, and meets CPU budget', async () => {
    const ring = debugRing();
    const mock = createMockDevice(true);
    const pass = new CliffSprayPass();
    pass.setHeightSampler(steepSeaCliffSampler);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.92, 0.1, 0.16] });
    await pass.init(mock.device, ring);

    const frameUniforms = {} as GPUBuffer;
    const view = emptyViewState();
    view.ts0 = 0;
    view.s = 1200;
    view.u = 20;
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
      origin: { absS: 1200, u: 20, h: 0 },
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
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(15);
    expect(mock.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(mock.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(mock.draw).toHaveBeenCalledWith(6, pass.stats.lastVisibleCount, 0, 0);
    expect(mock.beginRenderPass).not.toHaveBeenCalled();

    // Reduced motion freezes simT to exact Math.fround(CLIFF_SPRAY_FROZEN_TIME_S) across +40 s
    // and steady-state bit-exact dedup skips the second uniform & instance upload (0 bytes).
    pass.setReducedMotion(true);
    const paramSnapshots: number[] = [];
    mock.writeBuffer.mockImplementation(
      (_buf, _off, data: ArrayBuffer, byteOffset: number, len: number) => {
        if (len === 48) {
          paramSnapshots.push(new Float32Array(data, byteOffset, 1)[0] ?? -1);
        }
      },
    );
    pass.encode({ ...ctx, timeS: 4.0 });
    expect(pass.stats.lastUploadedBytes).toBe(48);
    pass.encode({ ...ctx, timeS: 44.0 });
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(paramSnapshots).toEqual([Math.fround(CLIFF_SPRAY_FROZEN_TIME_S)]);

    // Warm-frame CPU pack budget (real budget < 0.15 ms; 10x CI cap = 1.5 ms)
    const scratch = createCliffSprayScratch();
    packCliffSprayInto(ring, 1200, 20, 128, steepSeaCliffSampler, scratch);
    const bench = await measureBudget(() => {
      packCliffSprayInto(ring, 1200.25, 20, 128, steepSeaCliffSampler, scratch);
    });
    console.log(
      `[cliff-spray] CPU warm pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(1.5);

    // Standalone fallback reuses pre-allocated render pass descriptor, calls setViewport, and closes pass in try/finally on throw.
    const standalonePass = {
      setViewport: mock.setViewport,
      setScissorRect: mock.setScissorRect,
      setPipeline: mock.setPipeline,
      setBindGroup: mock.setBindGroup,
      draw: mock.draw,
      end: mock.end,
    };
    const seenDescs: GPURenderPassDescriptor[] = [];
    const standaloneBegin = vi.fn((desc: GPURenderPassDescriptor) => {
      seenDescs.push(desc);
      return standalonePass;
    });
    const standaloneCtx: HifiFrameContext = {
      ...ctx,
      sharedColorPass: undefined,
      encoder: { beginRenderPass: standaloneBegin } as unknown as GPUCommandEncoder,
    };
    pass.setReducedMotion(false);
    mock.end.mockClear();
    mock.setViewport.mockClear();
    pass.encode(standaloneCtx);
    pass.encode(standaloneCtx);
    expect(seenDescs).toHaveLength(2);
    expect(seenDescs[0]).toBe(seenDescs[1]);
    expect(mock.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(mock.end).toHaveBeenCalledTimes(2);
    const firstDesc = seenDescs[0];
    expect(firstDesc).toBeDefined();
    const firstColor = (
      firstDesc?.colorAttachments as GPURenderPassColorAttachment[] | undefined
    )?.[0];
    expect(firstColor?.view).toBeUndefined();
    expect(firstDesc?.depthStencilAttachment?.view).toBeUndefined();

    mock.draw.mockImplementationOnce(() => {
      throw new Error('injected draw failure');
    });
    expect(() => pass.encode(standaloneCtx)).toThrow('injected draw failure');
    expect(mock.end).toHaveBeenCalledTimes(3);
    expect(firstColor?.view).toBeUndefined();
    expect(firstDesc?.depthStencilAttachment?.view).toBeUndefined();

    // Missing frameUniforms or standalone targets safely skip with 0 draws & 0 writeBuffer calls.
    mock.draw.mockClear();
    mock.writeBuffer.mockClear();
    pass.encode({ ...ctx, frameUniforms: undefined as unknown as GPUBuffer });
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(pass.stats.lastDrawCalls).toBe(0);
    pass.encode({ ...standaloneCtx, colorView: undefined as unknown as GPUTextureView });
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(mock.draw).not.toHaveBeenCalled();
    expect(mock.writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
  });

  it('hardens Option B band counts, ts0=1e305 overflow wrap, f16->f32 fallback, and Metal-3 WGSL safety', async () => {
    const ring = debugRing();
    const cylDefault: RingSpec = {
      ...bandedCylinder(6),
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    expect(cliffSprayOneillBandPairCount(cylDefault)).toBe(3);
    expect(cliffSprayOneillBandPairCount({ ...cylDefault, ends: 'rim' })).toBe(0);
    expect(cliffSprayOneillBandPairCount({ ...cylDefault, bands: 0 })).toBe(0);
    expect(cliffSprayOneillBandPairCount({ ...cylDefault, bands: 30 })).toBe(12);
    expect(
      cliffSpraySkipReason(
        { ...ring, condition: '  WRECKED ' as unknown as RingSpec['condition'] },
        30,
        true,
      ),
    ).toBe('wrecked');

    const extremeS = wrapCliffSprayAbsS({ ts0: 1e305, s: 17.25 }, ring.circumferenceM);
    expect(Number.isFinite(extremeS)).toBe(true);
    expect(extremeS).toBeGreaterThanOrEqual(0);
    expect(extremeS).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapCliffSprayAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

    // shader-f16 compile failure cleanly falls back to f32.
    let attempts = 0;
    const f16FallbackDevice = {
      features: { has: (f: string) => f === 'shader-f16' },
      createShaderModule: ({ code }: { code: string }) => ({ code }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: { vertex: { module: { code: string } } }) => {
        attempts++;
        if (desc.vertex.module.code.includes('enable f16;')) {
          throw new Error('injected f16 compile failure');
        }
        return { label: 'f32-fallback' };
      },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;
    const pass = new CliffSprayPass();
    await pass.init(f16FallbackDevice, ring);
    expect(attempts).toBe(2);
    expect(pass.usingF16).toBe(false);
    pass.destroy();

    for (const src of [CLIFF_SPRAY_SHADER_WGSL, CLIFF_SPRAY_SHADER_F16_WGSL]) {
      expect(src).toContain('clampCliffSprayHdr(');
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).not.toContain('discard;');
      expect(src).not.toMatch(/\bnormalize\s*\(/);
    }
  });
});
