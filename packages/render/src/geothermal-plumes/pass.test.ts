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
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import * as localPassModule from './pass.ts';
import createGeothermalPlumesPass, {
  buildGeothermalPlumesShaderWgsl,
  deviceHasShaderF16,
  flag,
  GEOTHERMAL_PLUMES_HDR_CAP,
  GEOTHERMAL_PLUMES_SHADER_F16_WGSL,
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
  geothermalPlumesOneillBandPairCount,
  geothermalPlumesSkipReason,
  isGeothermalInOneillWindow,
  isGeothermalPosInOneillWindow,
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

    const all = [{ id: 'geothermal-plumes', module: localPassModule }] satisfies PassEntry[];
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

    // Defaulted O'Neill Option B (`ends: 'caps'`, `generator: 'oneill-banded-v1'`, omitted `bands`)
    // normalizes to 3 land+window pairs and excludes glass window strips + seam margin cleanly.
    const defaultedCyl: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const oddCyl: RingSpec = { ...cyl, bands: 3 };
    const optionACyl: RingSpec = { ...cyl, bands: 1, generator: 'oneill-banded-v1' };
    expect(geothermalPlumesOneillBandPairCount(cyl)).toBe(3);
    expect(geothermalPlumesOneillBandPairCount(oddCyl)).toBe(3);
    expect(geothermalPlumesOneillBandPairCount(defaultedCyl)).toBe(3);
    expect(geothermalPlumesOneillBandPairCount(optionACyl)).toBe(0);
    expect(geothermalPlumesOneillBandPairCount(ring)).toBe(0);

    const winCenterS = (3 * cyl.circumferenceM) / 12;
    const landCenterS = cyl.circumferenceM / 12;
    expect(isGeothermalInOneillWindow(defaultedCyl, winCenterS)).toBe(true);
    expect(isGeothermalInOneillWindow(defaultedCyl, landCenterS)).toBe(false);
    const seamS = cyl.circumferenceM / 6;
    expect(isGeothermalInOneillWindow(defaultedCyl, seamS - 10, 60)).toBe(true);
    expect(isGeothermalInOneillWindow(defaultedCyl, seamS - 10, 0)).toBe(false);

    const winTile = Math.floor(winCenterS / TILE_BASE_M);
    const winRem = winCenterS - winTile * TILE_BASE_M;
    expect(
      isGeothermalPosInOneillWindow(defaultedCyl, { ts0: winTile, s: winRem, u: 0, h: 95 }),
    ).toBe(true);
    expect(
      isGeothermalPosInOneillWindow(optionACyl, { ts0: winTile, s: winRem, u: 0, h: 95 }),
    ).toBe(false);

    let defaultedChecked = 0;
    for (let sPos = 0; sPos < defaultedCyl.circumferenceM; sPos += 2_048) {
      const c = packGeothermalPlumesInto(
        defaultedCyl,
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
        const puffS = floorMod(sPos + ds, defaultedCyl.circumferenceM);
        expect(isGeothermalInOneillWindow(defaultedCyl, puffS, 0)).toBe(false);
        defaultedChecked++;
      }
    }
    expect(defaultedChecked).toBeGreaterThan(20);

    // Total GPU buffer stays tiny (< 16 KiB).
    expect(GEOTHERMAL_MAX_PUFFS * GEOTHERMAL_PUFF_BYTES).toBeLessThan(16 * 1024);
  });

  it('enforces WGSL invariants: f16/f32 parity, hue-preserving HDR cap, zero discard/pow/derivatives, and reducedMotion freeze', () => {
    const f32Wgsl = GEOTHERMAL_PLUMES_SHADER_WGSL;
    const f16Wgsl = GEOTHERMAL_PLUMES_SHADER_F16_WGSL;
    expect(f16Wgsl).toBe(buildGeothermalPlumesShaderWgsl(true));
    expect(GEOTHERMAL_PLUMES_HDR_CAP).toBe(1.85);

    expect(f32Wgsl).toContain('alias gpf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias gpf16 = f16;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      const code = src.replace(/\/\/[^\n]*/g, '');
      expect(code).toContain('hgPhase');
      expect(code).toContain('gpParams.config.y');
      expect(code).toContain('const GP_HDR_CAP: f32 = 1.85;');
      expect(code).toContain('fn clampGeothermalHdr(');
      expect(code).toContain('vec3<f32>(64.0)');
      expect(code).not.toContain('discard;');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(code).not.toMatch(/\bmeta\s*:/);
      const smoothsteps = code.matchAll(
        /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      );
      for (const m of smoothsteps) {
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }
    }
  });

  it('coalesces 1 single draw into sharedColorPass (even read-only depth) without WebGPU global stubs, skips 0 draws on airless rings, and meets CPU budget', async () => {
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
      sharedColorPass: { encoder: sharedPassEncoder, hasDepth: false, hasReadOnlyDepth: true },
      prepassRan: true,
    };

    // Airless world -> 0 draws.
    pass.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.0 } });
    pass.encode(hifiCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('uninhabitable');
    expect(fake.draws).toHaveLength(0);

    // Atmospheric world -> 1 coalesced instanced draw into read-only-depth sharedColorPass even without standalone views.
    pass.setRing(ring);
    pass.encode({
      ...hifiCtx,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
    } as HifiFrameContext);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(fake.draws).toHaveLength(1);
    expect(fake.beginPassCount).toBe(0);

    pass.destroy();

    // CPU packing budget: real target < 0.25 ms; 10x CI threshold = 2.5 ms.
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

  it('exposes options/f16 getters, falls back on async pipeline rejection, resets f16 on destroy, and clears standalone views when end() throws', async () => {
    const ring = debugRing();
    const fake = makeFakeDevice();
    let syncCreated = 0;
    const f16Device = {
      ...fake.device,
      features: new Set<string>(['shader-f16']),
      createRenderPipeline: () => {
        syncCreated++;
        return {} as GPURenderPipeline;
      },
      createRenderPipelineAsync: async () => {
        throw new Error('async pipeline unavailable');
      },
    } as unknown as GPUDevice;

    expect(deviceHasShaderF16(f16Device)).toBe(true);
    expect(deviceHasShaderF16(fake.device)).toBe(false);
    expect(deviceHasShaderF16(null)).toBe(false);

    const pass = createGeothermalPlumesPass({
      enabled: false,
      reducedMotion: true,
      drawDistanceM: 3_200,
      groundSampler: () => 115.0,
    });
    expect(pass.enabled).toBe(false);
    expect(pass.reducedMotion).toBe(true);
    expect(pass.drawDistanceM).toBe(3_200);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    pass.setEnabled(true);
    pass.setReducedMotion(false);
    await pass.init(f16Device, ring);
    expect(syncCreated).toBe(1);
    expect(pass.usingF16).toBe(true);

    const view = emptyViewState();
    view.h = 135;
    view.fovRad = 1.2;

    const throwingEncoder = {
      beginRenderPass: () => ({
        ...fake.makePassEncoder(),
        end: () => {
          throw new Error('simulated rp.end() error');
        },
      }),
    } as unknown as GPUCommandEncoder;

    const ctx: HifiFrameContext = {
      device: f16Device,
      encoder: throwingEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 10.0,
      dtS: 1 / 60,
      quality: 'high',
      width: 1280,
      height: 720,
    };

    expect(() => pass.encode(ctx)).toThrow('simulated rp.end() error');

    pass.encode({ ...ctx, encoder: fake.encoder });
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.lastUsedF16).toBe(true);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
  });
});
