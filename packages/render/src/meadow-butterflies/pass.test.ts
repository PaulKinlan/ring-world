// Deterministic Node tests for daytime lowland meadow & cloud-forest fluttering butterfly swarms
// (`?flags=meadow-butterflies`, order 383 = PASS_ORDER.clouds + 73).
import {
  emptyViewState,
  type FrameContext,
  PASS_ORDER,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import createMeadowButterfliesPass, {
  buildMeadowButterfliesShaderWgsl,
  deviceHasShaderF16,
  flag,
  MEADOW_BUTTERFLIES_HDR_CAP,
  MEADOW_BUTTERFLIES_SHADER_F16_WGSL,
  MEADOW_BUTTERFLIES_SHADER_WGSL,
  MeadowButterfliesPass,
} from './pass.ts';
import {
  createMeadowButterfliesScratch,
  isMeadowButterfliesInOneillWindow,
  isMeadowButterfliesPosInOneillWindow,
  MEADOW_BUTTERFLIES_CAPS,
  MEADOW_BUTTERFLIES_FLAG,
  MEADOW_BUTTERFLIES_FROZEN_TIME_S,
  MEADOW_BUTTERFLIES_INSTANCE_FLOATS,
  MEADOW_BUTTERFLIES_MAX_AGL_M,
  MEADOW_BUTTERFLIES_PASS_ORDER,
  type MeadowButterfliesHeightSampler,
  meadowButterfliesOneillBandPairCount,
  packMeadowButterfliesInto,
} from './placement.ts';

interface MockDeviceCapture {
  device: GPUDevice;
  writeCalls: Array<{ buffer: GPUBuffer; offset: number; floats: Float32Array }>;
  drawCalls: Array<{ v: number; i: number; coalesced: boolean }>;
  viewports: Array<[number, number, number, number]>;
  standalonePasses: number;
  destroyedBuffers: number;
}

function makeMockDevice(hasF16 = false): MockDeviceCapture {
  const writeCalls: MockDeviceCapture['writeCalls'] = [];
  const drawCalls: MockDeviceCapture['drawCalls'] = [];
  const viewports: MockDeviceCapture['viewports'] = [];
  const capture: MockDeviceCapture = {
    device: null as unknown as GPUDevice,
    writeCalls,
    drawCalls,
    viewports,
    standalonePasses: 0,
    destroyedBuffers: 0,
  };

  const device = {
    features: {
      has(name: string): boolean {
        return name === 'shader-f16' ? hasF16 : false;
      },
    },
    createShaderModule: (desc: GPUShaderModuleDescriptor) => ({ desc }),
    createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => ({ desc }),
    createPipelineLayout: (desc: GPUPipelineLayoutDescriptor) => ({ desc }),
    createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => ({ desc }),
    createBuffer: (desc: GPUBufferDescriptor) => ({
      desc,
      destroy() {
        capture.destroyedBuffers++;
      },
    }),
    createBindGroup: (desc: GPUBindGroupDescriptor) => ({ desc }),
    queue: {
      writeBuffer(
        buffer: GPUBuffer,
        offset: number,
        data: BufferSource,
        dataOffset = 0,
        size?: number,
      ) {
        let view: Float32Array;
        if (data instanceof ArrayBuffer) {
          const byteLen = size ?? data.byteLength - dataOffset;
          view = new Float32Array(data.slice(dataOffset, dataOffset + byteLen));
        } else {
          const ab = data.buffer as ArrayBuffer;
          const start = data.byteOffset + dataOffset;
          const byteLen = size ?? data.byteLength - dataOffset;
          view = new Float32Array(ab.slice(start, start + byteLen));
        }
        writeCalls.push({ buffer, offset, floats: view });
      },
    },
  } as unknown as GPUDevice;

  capture.device = device;
  return capture;
}

function makeFrameCtx(
  capture: MockDeviceCapture,
  ring: RingSpec,
  opts: {
    width?: number;
    height?: number;
    internalWidth?: number;
    internalHeight?: number;
    quality?: 'low' | 'high';
    timeS?: number;
    camH?: number;
    camS?: number;
    camU?: number;
    sharedColorPass?: boolean;
    hasDepth?: boolean;
    hasReadOnlyDepth?: boolean;
    frameUniforms?: GPUBuffer;
  } = {},
): HifiFrameContext {
  const view = emptyViewState();
  const absSVal = opts.camS ?? 1000;
  view.ts0 = Math.floor(absSVal / TILE_BASE_M);
  view.s = absSVal - view.ts0 * TILE_BASE_M;
  view.u = opts.camU ?? 0;
  view.h = opts.camH ?? 24;

  const sharedEnc = {
    setViewport(x: number, y: number, w: number, h: number) {
      capture.viewports.push([x, y, w, h]);
    },
    setPipeline() {},
    setBindGroup() {},
    draw(v: number, i = 1) {
      capture.drawCalls.push({ v, i, coalesced: true });
    },
  } as unknown as GPURenderPassEncoder;

  const encoder = {
    beginRenderPass() {
      capture.standalonePasses++;
      return {
        setViewport(x: number, y: number, w: number, h: number) {
          capture.viewports.push([x, y, w, h]);
        },
        setPipeline() {},
        setBindGroup() {},
        draw(v: number, i = 1) {
          capture.drawCalls.push({ v, i, coalesced: false });
        },
        end() {},
      };
    },
  } as unknown as GPUCommandEncoder;

  const ctx: HifiFrameContext = {
    device: capture.device,
    encoder,
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: opts.frameUniforms ?? ({ label: 'fu-1' } as unknown as GPUBuffer),
    view,
    origin: { absS: absSVal, u: view.u, h: 0 },
    ring,
    width: opts.width ?? 1280,
    height: opts.height ?? 720,
    timeS: opts.timeS ?? 22.5,
    quality: opts.quality ?? 'high',
    targets:
      opts.internalWidth !== undefined && opts.internalHeight !== undefined
        ? ({
            internalWidth: opts.internalWidth,
            internalHeight: opts.internalHeight,
          } as unknown as HifiFrameContext['targets'])
        : undefined,
    sharedColorPass: opts.sharedColorPass
      ? {
          encoder: sharedEnc,
          hasDepth: opts.hasDepth ?? true,
          hasReadOnlyDepth: opts.hasReadOnlyDepth,
        }
      : undefined,
  };
  return ctx;
}

/** Gentle sunlit lowland meadow (`h = 20 + 0.08 * sin(...)`, `slope <= 0.12 <= 0.35`). */
const SUNLIT_MEADOW_SAMPLER: MeadowButterfliesHeightSampler = (_ring, s, u) =>
  20 + Math.sin(s * 0.015) * 1.4 + Math.cos(u * 0.02) * 1.2;

/** Open ocean sampler (`h = -18 m`, zero meadows). */
const OCEAN_SAMPLER: MeadowButterfliesHeightSampler = () => -18.0;

/** Sheer cliff sampler (`slope = 0.85 > 0.35`, zero meadows). */
const SHEER_CLIFF_SAMPLER: MeadowButterfliesHeightSampler = (_ring, _s, u) =>
  20 + Math.abs(u) * 0.85;

describe('MeadowButterfliesPass (?flags=meadow-butterflies, order 383)', () => {
  it('auto-discovers behind ?flags=meadow-butterflies at unused order 383 (PASS_ORDER.clouds + 73)', () => {
    expect(flag).toBe(MEADOW_BUTTERFLIES_FLAG);
    expect(MEADOW_BUTTERFLIES_PASS_ORDER).toBe(PASS_ORDER.clouds + 73);
    expect(MEADOW_BUTTERFLIES_PASS_ORDER).toBe(383);

    const discovered = [
      { id: 'meadow-butterflies', module: localPassModule },
    ] satisfies PassEntry[];
    const entry = discovered.find((d) => d.id === 'meadow-butterflies');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(MEADOW_BUTTERFLIES_FLAG);
    expect(entry?.module.default).toBe(createMeadowButterfliesPass);

    const off = enabledPasses(discovered, new Set());
    expect(off.some((p) => p.id === 'meadow-butterflies')).toBe(false);

    const on = enabledPasses(discovered, new Set([MEADOW_BUTTERFLIES_FLAG]));
    const inst = on.find((p) => p.id === 'meadow-butterflies');
    expect(inst).toBeDefined();
    expect(inst?.module.default().order).toBe(383);
  });

  it('composes algebraic f32 and shader-f16 WGSL cleanly with Early-Z premultiplied cutoff, hue-preserving HDR cap & zero pow/derivatives', () => {
    const f32Code = buildMeadowButterfliesShaderWgsl(false);
    const f16Code = buildMeadowButterfliesShaderWgsl(true);

    expect(f32Code).toBe(MEADOW_BUTTERFLIES_SHADER_WGSL);
    expect(f16Code).toBe(MEADOW_BUTTERFLIES_SHADER_F16_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');

    for (const code of [f32Code, f16Code]) {
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).toContain('clampMeadowButterfliesHdr(');
      expect(code).toContain('const MB_HDR_CAP: f32 = 0.55;');
      expect(code).not.toMatch(/\bdiscard\b/);
      expect(code).not.toMatch(/(\w+(?:\.\w+)*)\s*==\s*\1\b/);
      expect(code).not.toMatch(/\bnormalize\s*\(\s*cross\s*\(/);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      expect(code).not.toMatch(/\bmeta\b/);
    }
  });

  it('places deterministic 3-species swarms over gentle meadows, respects AGL <= 45 m & O’Neill window strips', () => {
    const gardenRing: RingSpec = {
      ...debugRing(),
      generator: 'terraced-garden-v1',
    };
    const scratchA = createMeadowButterfliesScratch();
    const scratchB = createMeadowButterfliesScratch();

    let probes = 0;
    const countingMeadow: MeadowButterfliesHeightSampler = (r, s, u) => {
      probes++;
      return SUNLIT_MEADOW_SAMPLER(r, s, u);
    };

    const first = packMeadowButterfliesInto(
      gardenRing,
      1200,
      0,
      24,
      'high',
      true,
      scratchA,
      countingMeadow,
    );
    expect(first.skipReason).toBe('none');
    expect(first.cacheHit).toBe(false);
    expect(first.visibleCount).toBeGreaterThan(30);
    expect(first.visibleCount).toBeLessThanOrEqual(MEADOW_BUTTERFLIES_CAPS.high);
    expect(probes).toBeGreaterThan(0);

    // Verify all 3 species palettes appear across the meadow swarm.
    const speciesSeen = new Set<number>();
    for (let i = 0; i < first.visibleCount; i++) {
      speciesSeen.add(scratchA.packed[i * MEADOW_BUTTERFLIES_INSTANCE_FLOATS + 8] ?? -1);
    }
    expect(speciesSeen.size).toBe(3);

    // Warm frame performs 0 height probes and produces bit-identical output.
    const probesBeforeWarm = probes;
    const warm = packMeadowButterfliesInto(
      gardenRing,
      1200,
      0,
      24,
      'high',
      true,
      scratchA,
      countingMeadow,
    );
    expect(warm.cacheHit).toBe(true);
    expect(warm.visibleCount).toBe(first.visibleCount);
    expect(probes).toBe(probesBeforeWarm);

    // Determinism across fresh scratch buffers.
    const second = packMeadowButterfliesInto(
      gardenRing,
      1200,
      0,
      24,
      'high',
      true,
      scratchB,
      SUNLIT_MEADOW_SAMPLER,
    );
    expect(second.visibleCount).toBe(first.visibleCount);
    expect(
      Array.from(
        scratchA.packed.subarray(0, first.visibleCount * MEADOW_BUTTERFLIES_INSTANCE_FLOATS),
      ),
    ).toEqual(
      Array.from(
        scratchB.packed.subarray(0, second.visibleCount * MEADOW_BUTTERFLIES_INSTANCE_FLOATS),
      ),
    );

    // Low quality tier strictly caps visible instances at MEADOW_BUTTERFLIES_CAPS.low.
    const lowRes = packMeadowButterfliesInto(
      gardenRing,
      1200,
      0,
      24,
      'low',
      true,
      scratchB,
      SUNLIT_MEADOW_SAMPLER,
    );
    expect(lowRes.visibleCount).toBeGreaterThan(0);
    expect(lowRes.visibleCount).toBeLessThanOrEqual(MEADOW_BUTTERFLIES_CAPS.low);

    // Ocean and sheer cliff terrain yield 0 butterflies ('no-meadow').
    const ocean = packMeadowButterfliesInto(
      gardenRing,
      1200,
      0,
      10,
      'high',
      true,
      createMeadowButterfliesScratch(),
      OCEAN_SAMPLER,
    );
    expect(ocean.visibleCount).toBe(0);
    expect(ocean.skipReason).toBe('no-meadow');

    const sheer = packMeadowButterfliesInto(
      gardenRing,
      1200,
      0,
      26,
      'high',
      true,
      createMeadowButterfliesScratch(),
      SHEER_CLIFF_SAMPLER,
    );
    expect(sheer.visibleCount).toBe(0);
    expect(sheer.skipReason).toBe('no-meadow');

    // AGL > 45 m fast-skips with 'high-altitude'.
    const highAlt = packMeadowButterfliesInto(
      gardenRing,
      1200,
      0,
      22 + MEADOW_BUTTERFLIES_MAX_AGL_M + 10,
      'high',
      true,
      createMeadowButterfliesScratch(),
      SUNLIT_MEADOW_SAMPLER,
    );
    expect(highAlt.visibleCount).toBe(0);
    expect(highAlt.skipReason).toBe('high-altitude');

    // O'Neill Option B cylinder (even 6, odd 3, and defaulted oneill-banded-v1) strictly excludes glass window strips.
    const defaultBandedRing: RingSpec = {
      ...debugRing(),
      circumferenceM: 20_480,
      radiusM: 20_480 / (Math.PI * 2),
      widthM: 32_000,
      ends: 'caps',
      generator: '  ONeill-Banded-V1  ',
      bands: undefined,
    };
    expect(meadowButterfliesOneillBandPairCount(defaultBandedRing)).toBe(3);
    expect(
      meadowButterfliesOneillBandPairCount({ ...defaultBandedRing, ends: 'caps', bands: 3 }),
    ).toBe(3);
    expect(
      meadowButterfliesOneillBandPairCount({ ...defaultBandedRing, ends: 'caps', bands: 6 }),
    ).toBe(3);
    expect(
      meadowButterfliesOneillBandPairCount({ ...defaultBandedRing, ends: 'caps', bands: 100 }),
    ).toBe(12);
    expect(
      meadowButterfliesOneillBandPairCount({ ...defaultBandedRing, ends: 'caps', bands: 1 }),
    ).toBe(0);
    expect(
      meadowButterfliesOneillBandPairCount({ ...defaultBandedRing, ends: 'rim', bands: 6 }),
    ).toBe(0);
    expect(
      isMeadowButterfliesPosInOneillWindow(defaultBandedRing, {
        ts0: 0,
        s: (3 * defaultBandedRing.circumferenceM) / 12,
      }),
    ).toBe(true);
    expect(
      isMeadowButterfliesPosInOneillWindow(defaultBandedRing, {
        ts0: 0,
        s: defaultBandedRing.circumferenceM / 12,
      }),
    ).toBe(false);
    expect(
      isMeadowButterfliesPosInOneillWindow(defaultBandedRing, {
        ts0: 1e305,
        s: (3 * defaultBandedRing.circumferenceM) / 12,
      }),
    ).toBeTypeOf('boolean');

    for (const cylRing of [
      {
        ...debugRing(),
        circumferenceM: 20_480,
        radiusM: 20_480 / (Math.PI * 2),
        widthM: 32_000,
        ends: 'caps' as const,
        bands: 6,
      },
      {
        ...debugRing(),
        circumferenceM: 20_480,
        radiusM: 20_480 / (Math.PI * 2),
        widthM: 32_000,
        ends: 'caps' as const,
        bands: 3,
      },
      defaultBandedRing,
    ]) {
      const circ = cylRing.circumferenceM;
      const cylScratch = createMeadowButterfliesScratch();
      let foundAnyLand = false;
      for (let step = 0; step < 12; step++) {
        const s = (step / 12) * circ;
        const r = packMeadowButterfliesInto(
          cylRing,
          s,
          0,
          25,
          'high',
          true,
          cylScratch,
          SUNLIT_MEADOW_SAMPLER,
        );
        if (r.visibleCount > 0) foundAnyLand = true;
        for (let i = 0; i < cylScratch.recordCount; i++) {
          const rec = cylScratch.records[i];
          if (!rec) continue;
          expect(isMeadowButterfliesInOneillWindow(cylRing, rec.absS)).toBe(false);
        }
      }
      expect(foundAnyLand).toBe(true);
    }
  });

  it('enforces strict 0-draw / 0-writeBuffer skips across all barren-biome, altitude, night & inactive gates', async () => {
    const capture = makeMockDevice(true);
    const ring = debugRing();
    const pass = new MeadowButterfliesPass();
    pass.setHeightSampler(SUNLIT_MEADOW_SAMPLER);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.3, 0.2, 0.92] });
    await pass.init(capture.device, ring);

    const assertSkipped = (
      ctx: FrameContext,
      expectedReason: typeof pass.stats.lastSkippedReason,
    ) => {
      const wBefore = capture.writeCalls.length;
      const dBefore = capture.drawCalls.length;
      pass.encode(ctx);
      expect(pass.stats.lastSkippedReason).toBe(expectedReason);
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(pass.stats.lastVisibleCount).toBe(0);
      expect(capture.writeCalls.length).toBe(wBefore);
      expect(capture.drawCalls.length).toBe(dBefore);
    };

    // 1. Disabled
    pass.setEnabled(false);
    assertSkipped(makeFrameCtx(capture, ring, { sharedColorPass: true }), 'inactive');
    pass.setEnabled(true);

    // 2. Zero viewport
    assertSkipped(makeFrameCtx(capture, ring, { width: 0, height: 720 }), 'zero-viewport');

    // 3. Airless
    const airless: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } };
    pass.setRing(airless);
    assertSkipped(makeFrameCtx(capture, airless), 'airless');

    // 4. Wrecked
    const wrecked: RingSpec = { ...ring, condition: 'wrecked' };
    pass.setRing(wrecked);
    assertSkipped(makeFrameCtx(capture, wrecked), 'wrecked');

    // 5. Barren / snow / arid biomes (glacial-icecap-v1, desert-dunes-v1, salt-flats-v1, mesa-buttes-v1)
    for (const gen of ['glacial-icecap-v1', 'desert-dunes-v1', 'salt-flats-v1', 'mesa-buttes-v1']) {
      const barren: RingSpec = { ...ring, generator: gen };
      pass.setRing(barren);
      assertSkipped(makeFrameCtx(capture, barren), 'barren-biome');
    }

    // 6. Frigid star
    const frigid: RingSpec = { ...ring, star: { ...ring.star, luminositySun: 0.12 } };
    pass.setRing(frigid);
    assertSkipped(makeFrameCtx(capture, frigid), 'barren-biome');

    // 7. Night / low sun (< 0.08 rad)
    pass.setRing(ring);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.999, 0.0, 0.04] });
    assertSkipped(makeFrameCtx(capture, ring), 'night');

    // 8. High altitude (AGL > 45 m)
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.3, 0.2, 0.92] });
    assertSkipped(makeFrameCtx(capture, ring, { camH: 95 }), 'high-altitude');

    // 9. No meadow (open ocean)
    pass.setHeightSampler(OCEAN_SAMPLER);
    assertSkipped(makeFrameCtx(capture, ring, { camH: 10 }), 'no-meadow');

    pass.destroy();
    expect(capture.destroyedBuffers).toBe(2);
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA viewport, standalone fallback & exact reducedMotion freeze', async () => {
    const capture = makeMockDevice(true);
    const ring: RingSpec = { ...debugRing(), generator: 'cloud-forest-v1' };
    const pass = new MeadowButterfliesPass();
    pass.setHeightSampler(SUNLIT_MEADOW_SAMPLER);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.35, 0.22, 0.88] });
    await pass.init(capture.device, ring);

    // Coalesced sharedColorPass with HiFi-TAA scaled internal dimensions (640x360 vs 1280x720)
    pass.encode(
      makeFrameCtx(capture, ring, {
        width: 1280,
        height: 720,
        internalWidth: 640,
        internalHeight: 360,
        sharedColorPass: true,
        hasDepth: true,
        timeS: 44.2,
      }),
    );
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(0);
    expect(capture.viewports[0]).toEqual([0, 0, 640, 360]);
    expect(capture.drawCalls[0]).toEqual({ v: 6, i: pass.stats.lastVisibleCount, coalesced: true });
    expect(capture.standalonePasses).toBe(0);

    // Standalone fallback when sharedColorPass is absent (including HiFi-TAA viewport)
    pass.encode(
      makeFrameCtx(capture, ring, {
        width: 1280,
        height: 720,
        internalWidth: 640,
        internalHeight: 360,
        sharedColorPass: false,
        timeS: 44.2,
      }),
    );
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(capture.standalonePasses).toBe(1);
    expect(capture.viewports[1]).toEqual([0, 0, 640, 360]);

    // Exact reducedMotion freeze writes MEADOW_BUTTERFLIES_FROZEN_TIME_S on first frame and 0 B steady-state on identical frames.
    pass.setReducedMotion(true);
    pass.encode(makeFrameCtx(capture, ring, { sharedColorPass: true, timeS: 100.5 }));
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    const paramsA = capture.writeCalls[capture.writeCalls.length - 1]?.floats;
    expect(paramsA?.[0]).toBe(Math.fround(MEADOW_BUTTERFLIES_FROZEN_TIME_S));
    expect(paramsA?.[2]).toBe(Math.fround(MEADOW_BUTTERFLIES_HDR_CAP));

    const writesBeforeSteady = capture.writeCalls.length;
    pass.encode(makeFrameCtx(capture, ring, { sharedColorPass: true, timeS: 999.75 }));
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(capture.writeCalls.length).toBe(writesBeforeSteady);

    // Coalesces cleanly with hasReadOnlyDepth even when standalone targets are omitted.
    const roCtx: HifiFrameContext = {
      ...makeFrameCtx(capture, ring, {
        sharedColorPass: true,
        hasDepth: false,
        hasReadOnlyDepth: true,
        timeS: 999.75,
      }),
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      encoder: undefined as unknown as GPUCommandEncoder,
    };
    pass.encode(roCtx);
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);

    // Standalone call without targets skips with 0 writeBuffer / 0 draws.
    const noTargetCtx: HifiFrameContext = {
      ...makeFrameCtx(capture, ring, { sharedColorPass: false, timeS: 500 }),
      colorView: undefined as unknown as GPUTextureView,
    };
    const writesBeforeNoTarget = capture.writeCalls.length;
    pass.encode(noTargetCtx);
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(capture.writeCalls.length).toBe(writesBeforeNoTarget);

    pass.destroy();
    expect(pass.stats.lastUsedF16).toBe(false);
    expect(pass.stats.lastUploadedBytes).toBe(0);
  });

  it('falls back cleanly from f16 to f32 pipeline and respects async init/destroy races', async () => {
    const capture = makeMockDevice(true);
    expect(deviceHasShaderF16(capture.device)).toBe(true);
    expect(deviceHasShaderF16(null)).toBe(false);

    let pipelineCalls = 0;
    const f16FallbackDevice = {
      ...capture.device,
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        pipelineCalls++;
        if (desc.label?.includes('f16')) {
          throw new Error('simulated f16 compile failure');
        }
        return { desc };
      },
    } as unknown as GPUDevice;

    const pass = createMeadowButterfliesPass({
      heightSampler: SUNLIT_MEADOW_SAMPLER,
      debugOverride: { sunVisible: 1, sunDirLocal: [0.3, 0.2, 0.9] },
    });
    const ring = debugRing();
    await pass.init(f16FallbackDevice, ring);
    expect(pipelineCalls).toBe(2);
    expect(pass.stats.lastUsedF16).toBe(false);

    // Re-init destroys previous buffers cleanly, and destroy() cancels in-flight init.
    await pass.init(capture.device, ring);
    expect(pass.stats.lastUsedF16).toBe(true);
    expect(capture.destroyedBuffers).toBe(2);

    pass.destroy();
    expect(capture.destroyedBuffers).toBe(4);
  });

  it('meets warm-frame CPU pack budget (< 0.15 ms/frame target, 10x CI guard)', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'terraced-garden-v1' };
    const scratch = createMeadowButterfliesScratch();
    const res1 = packMeadowButterfliesInto(
      ring,
      1500,
      0,
      25,
      'high',
      true,
      scratch,
      SUNLIT_MEADOW_SAMPLER,
    );
    const res2 = packMeadowButterfliesInto(
      ring,
      1500.25,
      0,
      25,
      'high',
      true,
      scratch,
      SUNLIT_MEADOW_SAMPLER,
    );
    expect(res1).toBe(scratch.result);
    expect(res2).toBe(scratch.result);
    expect(res2.cacheHit).toBe(true);

    // Real budget: < 0.15 ms/frame (10x CI wall-clock guard = 1.5 ms/frame)
    const bench = await measureBudget(() => {
      packMeadowButterfliesInto(ring, 1500.25, 0, 25, 'high', true, scratch, SUNLIT_MEADOW_SAMPLER);
    });
    console.log(
      `cpu.meadow-butterflies warm pack: ${bench.ms.toFixed(4)} ms raw (${bench.normalisedMs.toFixed(4)} ms norm, factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(1.5);
  });

  it('skips 0 draws on setSerenityGain(<= 0.005) and uploads distinct ring-native uniform tints per ring seed', async () => {
    const capture = makeMockDevice(true);
    const ringA: RingSpec = { ...debugRing(), seed: 101n, generator: 'cloud-forest-v1' };
    const ringB: RingSpec = {
      ...ringA,
      seed: 999991n,
      star: { ...ringA.star, colorRGB: [1.18, 0.78, 0.56] },
    };
    const pass = new MeadowButterfliesPass();
    pass.setHeightSampler(SUNLIT_MEADOW_SAMPLER);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.35, 0.22, 0.88] });
    await pass.init(capture.device, ringA);

    pass.setSerenityGain(0, 0);
    pass.encode(makeFrameCtx(capture, ringA, { sharedColorPass: true, hasDepth: true, timeS: 10 }));
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(capture.writeCalls.length).toBe(0);

    pass.setSerenityGain(1, 1);
    pass.encode(makeFrameCtx(capture, ringA, { sharedColorPass: true, hasDepth: true, timeS: 10 }));
    expect(pass.stats.lastDrawCalls).toBe(1);

    pass.setRing(ringB);
    pass.encode(makeFrameCtx(capture, ringB, { sharedColorPass: true, hasDepth: true, timeS: 10 }));
    expect(pass.stats.lastDrawCalls).toBe(1);
    const uniformWrites = capture.writeCalls.filter((w) => w.floats.length <= 32);
    expect(uniformWrites.length).toBeGreaterThanOrEqual(2);
    const first = uniformWrites[0]?.floats;
    const last = uniformWrites[uniformWrites.length - 1]?.floats;
    expect(first).toBeDefined();
    expect(last).toBeDefined();
    expect(
      Boolean(first && last && first.some((v, idx) => Math.abs(v - (last[idx] ?? v)) > 1e-4)),
    ).toBe(true);
    pass.destroy();
  });
});
