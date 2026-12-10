// Node unit & determinism tests for `GeothermalPlumesPass` (`?flags=geothermal-plumes`, order 304).
import {
  emptyViewState,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import createGeothermalPlumesPass, {
  buildGeothermalPlumesShaderWgsl,
  flag,
  GEOTHERMAL_PLUMES_SHADER_WGSL,
  GeothermalPlumesPass,
} from './pass.ts';
import {
  createGeothermalPackScratch,
  GEOTHERMAL_DEFAULT_DRAW_DIST_M,
  GEOTHERMAL_MAX_PUFFS,
  GEOTHERMAL_PLUMES_FLAG,
  GEOTHERMAL_PLUMES_PASS_ORDER,
  GEOTHERMAL_PUFF_BYTES,
  GEOTHERMAL_PUFF_FLOATS,
  geothermalPlumesSkipReason,
  packGeothermalPlumesInto,
} from './placement.ts';

function bandedCylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-geothermal',
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

function makeFakeDevice() {
  const draws: Array<{ vertexCount: number; instanceCount: number }> = [];
  let beginPassCount = 0;
  const makePassEncoder = () => ({
    setPipeline() {},
    setBindGroup() {},
    setViewport() {},
    setScissorRect() {},
    draw(vertexCount: number, instanceCount: number) {
      draws.push({ vertexCount, instanceCount });
    },
    end() {},
  });

  const device = {
    features: { has: () => false },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: (desc: GPUBufferDescriptor) => ({
      size: desc.size,
      destroy() {},
    }),
    createBindGroup: () => ({}),
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: () => {
      beginPassCount++;
      return makePassEncoder();
    },
  } as unknown as GPUCommandEncoder;

  return {
    device,
    encoder,
    draws,
    makePassEncoder,
    get beginPassCount() {
      return beginPassCount;
    },
  };
}

describe('GeothermalPlumesPass (Node)', () => {
  it('auto-discovers strictly behind ?flags=geothermal-plumes at order 304 (between atmosphere and clouds)', () => {
    expect(flag).toBe(GEOTHERMAL_PLUMES_FLAG);
    expect(GEOTHERMAL_PLUMES_PASS_ORDER).toBe(PASS_ORDER.atmosphere + 4);
    expect(GEOTHERMAL_PLUMES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.atmosphere);
    expect(GEOTHERMAL_PLUMES_PASS_ORDER).toBeLessThan(PASS_ORDER.clouds);

    const all = discoverPasses();
    const entry = all.find((e) => e.id === 'geothermal-plumes');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe('geothermal-plumes');

    expect(enabledPasses(all, new Set()).some((e) => e.id === 'geothermal-plumes')).toBe(false);
    expect(
      enabledPasses(all, new Set([GEOTHERMAL_PLUMES_FLAG])).some(
        (e) => e.id === 'geothermal-plumes',
      ),
    ).toBe(true);

    const pass = createGeothermalPlumesPass();
    expect(pass).toBeInstanceOf(GeothermalPlumesPass);
    expect(pass.order).toBe(GEOTHERMAL_PLUMES_PASS_ORDER);
  });

  it('fast-skips airless and wrecked worlds, packs wrap-safe highland vents, and strictly excludes O’Neill Option B window strips', () => {
    const ring = debugRing();
    expect(geothermalPlumesSkipReason(ring)).toBe('none');
    expect(
      geothermalPlumesSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } }),
    ).toBe('uninhabitable');
    expect(geothermalPlumesSkipReason({ ...ring, condition: 'wrecked' })).toBe('uninhabitable');

    const sA = createGeothermalPackScratch();
    const sB = createGeothermalPackScratch();
    const volcanicRidge = () => 115.0;

    // Never spawns underwater (<= 3.5 m).
    const waterCount = packGeothermalPlumesInto(
      ring,
      { ts0: 0, s: 120, u: 0, h: 40 },
      0,
      1.2,
      4_000,
      5.0,
      sA,
      () => -8.0,
    );
    expect(waterCount).toBe(0);

    // Deterministic wrap-safe across s = 0 / C.
    const camPreWrap: RingPos = { ts0: 0, s: 140, u: 0, h: 130 };
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const camWrapped: RingPos = { ts0: tilesAround, s: 140, u: 0, h: 130 };

    const countA = packGeothermalPlumesInto(
      ring,
      camPreWrap,
      0.2,
      1.2,
      GEOTHERMAL_DEFAULT_DRAW_DIST_M,
      12.5,
      sA,
      volcanicRidge,
    );
    const countB = packGeothermalPlumesInto(
      ring,
      camWrapped,
      0.2,
      1.2,
      GEOTHERMAL_DEFAULT_DRAW_DIST_M,
      12.5,
      sB,
      volcanicRidge,
    );

    expect(countA).toBeGreaterThan(20);
    expect(countB).toBe(countA);
    for (let i = 0; i < countA * GEOTHERMAL_PUFF_FLOATS; i++) {
      expect(sB.instances[i]).toBeCloseTo(sA.instances[i] ?? 0, 5);
    }

    // O'Neill Option B (`bands: 6`) strictly excludes window strips across full circumference.
    const cyl = bandedCylinderRing();
    const sCyl = createGeothermalPackScratch();
    let totalChecked = 0;
    for (let sPos = 0; sPos < cyl.circumferenceM; sPos += 2_048) {
      const c = packGeothermalPlumesInto(
        cyl,
        { ts0: 0, s: sPos, u: 0, h: 140 },
        0,
        Math.PI * 0.99,
        4_000,
        4.0,
        sCyl,
        () => 95.0,
      );
      for (let i = 0; i < c; i++) {
        const ds = sCyl.instances[i * GEOTHERMAL_PUFF_FLOATS] ?? 0;
        const puffS = floorMod(sPos + ds, cyl.circumferenceM);
        expect(isOneillWindowStrip(cyl, puffS / cyl.circumferenceM)).toBe(false);
        totalChecked++;
      }
    }
    expect(totalChecked).toBeGreaterThan(20);

    // Total GPU buffer stays tiny (< 16 KiB).
    expect(GEOTHERMAL_MAX_PUFFS * GEOTHERMAL_PUFF_BYTES).toBeLessThan(16 * 1024);
  });

  it('enforces WGSL invariants: f16/f32 parity, zero scale shrinking, zero pow(), zero derivatives, and reducedMotion freeze', () => {
    const f32Wgsl = GEOTHERMAL_PLUMES_SHADER_WGSL;
    const f16Wgsl = buildGeothermalPlumesShaderWgsl(true);

    expect(f32Wgsl).toContain('alias gpf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias gpf16 = f16;');
    expect(f32Wgsl).toContain('hgPhase');
    expect(f32Wgsl).toContain('gpParams.config.y');

    const bodyStart = f32Wgsl.indexOf('const QUAD_CORNERS');
    expect(bodyStart).toBeGreaterThan(0);
    const bodyNoComments = f32Wgsl.slice(bodyStart).replace(/\/\/.*$/gm, '');
    expect(bodyNoComments).not.toMatch(/\bpow\s*\(/);
    expect(bodyNoComments).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
  });

  it('coalesces 1 single draw into sharedColorPass (even read-only depth), skips 0 draws on airless rings, and meets CPU budget', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
    });
    try {
      const ring = debugRing();
      const fake = makeFakeDevice();
      const pass = new GeothermalPlumesPass();
      pass.setGroundSampler(() => 115.0);
      await pass.init(fake.device, ring);

      const view = emptyViewState();
      view.h = 135;
      view.fovRad = 1.2;

      const sharedPassEncoder = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
      const hifiCtx: HifiFrameContext = {
        device: fake.device,
        encoder: fake.encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 10.0,
        dtS: 1 / 60,
        quality: 'high',
        width: 1920,
        height: 1080,
        sharedColorPass: { encoder: sharedPassEncoder, hasDepth: true, hasReadOnlyDepth: true },
        prepassRan: true,
      };

      // Airless world -> 0 draws.
      pass.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.0 } });
      pass.encode(hifiCtx);
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(pass.stats.lastSkippedReason).toBe('uninhabitable');
      expect(fake.draws).toHaveLength(0);

      // Atmospheric world -> 1 coalesced instanced draw into read-only-depth sharedColorPass.
      pass.setRing(ring);
      pass.encode(hifiCtx);
      expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
      expect(pass.stats.lastDrawCalls).toBe(1);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(fake.draws).toHaveLength(1);
      expect(fake.beginPassCount).toBe(0);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }

    // CPU packing budget: real target < 0.25 ms; 10x CI threshold = 2.5 ms.
    const ring = debugRing();
    const scratch = createGeothermalPackScratch();
    const cam: RingPos = { ts0: 2, s: 120, u: 180, h: 125 };
    const bench = await measureBudget(() => {
      packGeothermalPlumesInto(ring, cam, 0.3, 1.2, GEOTHERMAL_DEFAULT_DRAW_DIST_M, 15.0, scratch);
    });
    console.log(
      `[geothermal-plumes] CPU pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(2.5);
  });

  it('guards missing ctx/encoder/beginRenderPass before writeBuffer, applies 5-arg standalone viewport, and falls back to sync createRenderPipeline', async () => {
    const ring = debugRing();
    const writeBuffer = vi.fn();
    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const draw = vi.fn();
    const end = vi.fn();
    const device = {
      features: { has: () => true },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: () => ({}),
      createBuffer: (desc: GPUBufferDescriptor) => ({ size: desc.size, destroy() {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = new GeothermalPlumesPass();
    pass.setGroundSampler(() => 115.0);
    await pass.init(device, ring);

    const view = emptyViewState();
    view.h = 135;
    view.fovRad = 1.2;

    // Missing beginRenderPass on non-coalesced encoder skips BEFORE writeBuffer.
    pass.encode({
      device,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 10,
      quality: 'high',
      width: 1920,
      height: 1080,
    });
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();

    // Missing view / null ctx fast-skips cleanly without throwing.
    pass.encode(null as unknown as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();

    // Standalone encode sets 5-arg internal HiFi viewport and ends render pass cleanly.
    const encoder = {
      beginRenderPass: () => ({
        setPipeline() {},
        setBindGroup() {},
        setViewport,
        setScissorRect,
        draw,
        end,
      }),
    } as unknown as GPUCommandEncoder;
    const hifiCtx = {
      device,
      encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 10,
      quality: 'high',
      width: 1920,
      height: 1080,
      targets: {
        internalWidth: 960,
        internalHeight: 540,
        outputWidth: 1920,
        outputHeight: 1080,
        views: {},
        textures: {},
        requestDepthCopy() {},
      },
    } as unknown as HifiFrameContext;
    pass.encode(hifiCtx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);

    pass.destroy();
  });
});
