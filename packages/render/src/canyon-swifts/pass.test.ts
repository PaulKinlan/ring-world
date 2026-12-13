// Deterministic Node tests for wheeling cliff, karst-spire & canyon swift flocks
// (`?flags=canyon-swifts`, order 376 = PASS_ORDER.clouds + 66).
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
import createCanyonSwiftsPass, {
  buildCanyonSwiftsShaderWgsl,
  CANYON_SWIFTS_HDR_CAP,
  CANYON_SWIFTS_SHADER_F16_WGSL,
  CANYON_SWIFTS_SHADER_WGSL,
  CanyonSwiftsPass,
  deviceHasShaderF16,
  flag,
} from './pass.ts';
import {
  CANYON_SWIFTS_CAPS,
  CANYON_SWIFTS_FLAG,
  CANYON_SWIFTS_FROZEN_TIME_S,
  CANYON_SWIFTS_INSTANCE_FLOATS,
  CANYON_SWIFTS_MAX_AGL_M,
  CANYON_SWIFTS_PASS_ORDER,
  type CanyonSwiftsHeightSampler,
  canyonSwiftsOneillBandPairCount,
  canyonSwiftsStaticSkipReason,
  createCanyonSwiftsScratch,
  isCanyonSwiftsInOneillWindow,
  isCanyonSwiftsPosInOneillWindow,
  packCanyonSwiftsInto,
} from './placement.ts';

interface MockDeviceCapture {
  device: GPUDevice;
  writeCalls: Array<{ buffer: GPUBuffer; offset: number; floats: Float32Array }>;
  drawCalls: Array<{ v: number; i: number; coalesced: boolean }>;
  viewports: Array<[number, number, number, number]>;
  standaloneViewports: Array<[number, number, number, number]>;
  standaloneDescs: GPURenderPassDescriptor[];
  standalonePasses: number;
  destroyedBuffers: number;
}

function makeMockDevice(hasF16 = false): MockDeviceCapture {
  const writeCalls: MockDeviceCapture['writeCalls'] = [];
  const drawCalls: MockDeviceCapture['drawCalls'] = [];
  const viewports: MockDeviceCapture['viewports'] = [];
  const standaloneViewports: MockDeviceCapture['standaloneViewports'] = [];
  const standaloneDescs: GPURenderPassDescriptor[] = [];
  const capture: MockDeviceCapture = {
    device: null as unknown as GPUDevice,
    writeCalls,
    drawCalls,
    viewports,
    standaloneViewports,
    standaloneDescs,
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
    colorView?: GPUTextureView | null;
    depthView?: GPUTextureView | null;
    frameUniforms?: GPUBuffer;
  } = {},
): HifiFrameContext {
  const view = emptyViewState();
  const absSVal = opts.camS ?? 1000;
  view.ts0 = Math.floor(absSVal / TILE_BASE_M);
  view.s = absSVal - view.ts0 * TILE_BASE_M;
  view.u = opts.camU ?? 0;
  view.h = opts.camH ?? 45;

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
    beginRenderPass(desc: GPURenderPassDescriptor) {
      capture.standalonePasses++;
      capture.standaloneDescs.push(desc);
      return {
        setViewport(x: number, y: number, w: number, h: number) {
          capture.standaloneViewports.push([x, y, w, h]);
        },
        setScissorRect() {},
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
    colorView: (opts.colorView === undefined ? {} : opts.colorView) as GPUTextureView,
    depthView: (opts.depthView === undefined ? {} : opts.depthView) as GPUTextureView,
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

/** Synthetic steep karst-canyon cliff wall (`h = 26 + 0.72 * |u|`, `slope = 0.72 >= 0.42`, `h >= 26 m`). */
const STEEP_CLIFF_SAMPLER: CanyonSwiftsHeightSampler = (_ring, _absS, u) => 26 + Math.abs(u) * 0.72;

/** Flat lowland / open ocean sampler (`h = 2 m` or `-20 m`, zero steep cliffs). */
const FLAT_LOWLAND_SAMPLER: CanyonSwiftsHeightSampler = () => 2.0;

describe('CanyonSwiftsPass (?flags=canyon-swifts, order 376)', () => {
  it('auto-discovers behind ?flags=canyon-swifts at unused order 376 (PASS_ORDER.clouds + 66)', () => {
    expect(flag).toBe(CANYON_SWIFTS_FLAG);
    expect(CANYON_SWIFTS_PASS_ORDER).toBe(PASS_ORDER.clouds + 66);
    expect(CANYON_SWIFTS_PASS_ORDER).toBe(376);

    const discovered = [{ id: 'canyon-swifts', module: localPassModule }] satisfies PassEntry[];
    const entry = discovered.find((d) => d.id === 'canyon-swifts');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(CANYON_SWIFTS_FLAG);
    expect(entry?.module.default).toBe(createCanyonSwiftsPass);

    const off = enabledPasses(discovered, new Set());
    expect(off.some((p) => p.id === 'canyon-swifts')).toBe(false);

    const on = enabledPasses(discovered, new Set([CANYON_SWIFTS_FLAG]));
    const inst = on.find((p) => p.id === 'canyon-swifts');
    expect(inst).toBeDefined();
    expect(inst?.module.default().order).toBe(376);
  });

  it('composes algebraic f32 and shader-f16 WGSL cleanly with zero pow/derivatives and valid smoothstep', () => {
    const f32Code = buildCanyonSwiftsShaderWgsl(false);
    const f16Code = buildCanyonSwiftsShaderWgsl(true);

    expect(f32Code).toBe(CANYON_SWIFTS_SHADER_WGSL);
    expect(f16Code).toBe(CANYON_SWIFTS_SHADER_F16_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');

    for (const code of [f32Code, f16Code]) {
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).toContain('clampCanyonSwiftsHdr(');
      expect(code).not.toMatch(/\bdiscard\b/);
      expect(code).not.toMatch(/\bnormalize\s*\(/);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      expect(code).not.toMatch(/\bmeta\b/);
    }
  });

  it('places deterministic flocks off steep cliffs, respects generator gating, AGL ceiling & O’Neill window strips', () => {
    const karstRing: RingSpec = {
      ...debugRing(),
      generator: 'karst-towers-v1',
    };
    const scratchA = createCanyonSwiftsScratch();
    const scratchB = createCanyonSwiftsScratch();

    let probes = 0;
    const countingCliff: CanyonSwiftsHeightSampler = (r, s, u) => {
      probes++;
      return STEEP_CLIFF_SAMPLER(r, s, u);
    };

    const first = packCanyonSwiftsInto(
      karstRing,
      1200,
      0,
      48,
      'high',
      true,
      scratchA,
      countingCliff,
    );
    expect(first.skipReason).toBe('none');
    expect(first.cacheHit).toBe(false);
    expect(first.visibleCount).toBeGreaterThan(20);
    expect(first.visibleCount).toBeLessThanOrEqual(CANYON_SWIFTS_CAPS.high);
    expect(probes).toBeGreaterThan(0);

    // Warm frame on same camera pose performs 0 height probes and preserves bit-identical output.
    const probesBeforeWarm = probes;
    const warm = packCanyonSwiftsInto(
      karstRing,
      1200,
      0,
      48,
      'high',
      true,
      scratchA,
      countingCliff,
    );
    expect(warm).toBe(first);
    expect(warm.cacheHit).toBe(true);
    expect(warm.visibleCount).toBe(first.visibleCount);
    expect(probes).toBe(probesBeforeWarm);

    // Determinism across fresh scratch buffers.
    const second = packCanyonSwiftsInto(
      karstRing,
      1200,
      0,
      48,
      'high',
      true,
      scratchB,
      STEEP_CLIFF_SAMPLER,
    );
    expect(second.visibleCount).toBe(first.visibleCount);
    expect(
      Array.from(scratchA.packed.subarray(0, first.visibleCount * CANYON_SWIFTS_INSTANCE_FLOATS)),
    ).toEqual(
      Array.from(scratchB.packed.subarray(0, second.visibleCount * CANYON_SWIFTS_INSTANCE_FLOATS)),
    );

    // Changing scalar ring properties invalidates both ground and cell caches cleanly with zero string allocs.
    const nextSeedRing: RingSpec = { ...karstRing, seed: karstRing.seed + 1n };
    const nextRes = packCanyonSwiftsInto(
      nextSeedRing,
      1200,
      0,
      48,
      'high',
      true,
      scratchA,
      countingCliff,
    );
    expect(nextRes).toBe(first);
    expect(nextRes.cacheHit).toBe(false);
    expect(probes).toBeGreaterThan(probesBeforeWarm);

    // Low quality tier strictly caps visible instances at CANYON_SWIFTS_CAPS.low.
    const lowRes = packCanyonSwiftsInto(
      karstRing,
      1200,
      0,
      48,
      'low',
      true,
      scratchB,
      STEEP_CLIFF_SAMPLER,
    );
    expect(lowRes.visibleCount).toBeGreaterThan(0);
    expect(lowRes.visibleCount).toBeLessThanOrEqual(CANYON_SWIFTS_CAPS.low);

    // Flat lowlands & open ocean yield 0 swifts ('no-cliffs').
    const flatScratch = createCanyonSwiftsScratch();
    const flat = packCanyonSwiftsInto(
      karstRing,
      1200,
      0,
      48,
      'high',
      true,
      flatScratch,
      FLAT_LOWLAND_SAMPLER,
    );
    expect(flat.visibleCount).toBe(0);
    expect(flat.skipReason).toBe('no-cliffs');

    // AGL > 260 m fast-skips with 'high-altitude'.
    const highAlt = packCanyonSwiftsInto(
      karstRing,
      1200,
      0,
      26 + CANYON_SWIFTS_MAX_AGL_M + 25,
      'high',
      true,
      createCanyonSwiftsScratch(),
      STEEP_CLIFF_SAMPLER,
    );
    expect(highAlt.visibleCount).toBe(0);
    expect(highAlt.skipReason).toBe('high-altitude');

    // O'Neill Option B cylinder (both even 6 and odd 3 bands) strictly excludes glass window strips.
    for (const bands of [6, 3]) {
      const circumferenceM = 20_480;
      const cylRing: RingSpec = {
        ...debugRing(),
        circumferenceM,
        radiusM: circumferenceM / (Math.PI * 2),
        widthM: 32_000,
        ends: 'caps',
        bands,
      };
      const circ = cylRing.circumferenceM;
      const cylScratch = createCanyonSwiftsScratch();
      let foundAnyLand = false;
      for (let step = 0; step < 12; step++) {
        const s = (step / 12) * circ;
        const r = packCanyonSwiftsInto(
          cylRing,
          s,
          0,
          50,
          'high',
          true,
          cylScratch,
          STEEP_CLIFF_SAMPLER,
        );
        if (r.visibleCount > 0) foundAnyLand = true;
        for (let i = 0; i < cylScratch.recordCount; i++) {
          const rec = cylScratch.records[i];
          if (!rec) continue;
          expect(isCanyonSwiftsInOneillWindow(cylRing, rec.absS)).toBe(false);
        }
      }
      expect(foundAnyLand).toBe(true);
    }

    // Defaulted capped oneill-banded-v1 (omitted bands -> 3 pairs), Option A (bands=1 -> 0), open rim -> 0.
    const defaultBanded: RingSpec = {
      ...debugRing(),
      circumferenceM: 20_480,
      radiusM: 20_480 / (Math.PI * 2),
      widthM: 32_000,
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const optionACyl: RingSpec = { ...defaultBanded, bands: 1, generator: 'oneill-habitat-v1' };
    const openRim: RingSpec = { ...defaultBanded, ends: 'rim', bands: 6 };
    expect(canyonSwiftsOneillBandPairCount(defaultBanded)).toBe(3);
    expect(canyonSwiftsOneillBandPairCount(optionACyl)).toBe(0);
    expect(canyonSwiftsOneillBandPairCount(openRim)).toBe(0);

    const windowCenterS = (3 * defaultBanded.circumferenceM) / 12;
    const windowTs0 = Math.floor(windowCenterS / TILE_BASE_M);
    const windowLocalS = windowCenterS - windowTs0 * TILE_BASE_M;
    expect(isCanyonSwiftsInOneillWindow(defaultBanded, windowCenterS)).toBe(true);
    expect(
      isCanyonSwiftsPosInOneillWindow(defaultBanded, { ts0: windowTs0, s: windowLocalS }),
    ).toBe(true);
    expect(isCanyonSwiftsPosInOneillWindow(optionACyl, { ts0: windowTs0, s: windowLocalS })).toBe(
      false,
    );

    // Switching defaulted Option B -> Option A invalidates cell cache cleanly.
    const optScratch = createCanyonSwiftsScratch();
    const winRes = packCanyonSwiftsInto(
      defaultBanded,
      windowCenterS,
      0,
      50,
      'high',
      true,
      optScratch,
      STEEP_CLIFF_SAMPLER,
    );
    expect(winRes.visibleCount).toBe(0);
    const landRes = packCanyonSwiftsInto(
      optionACyl,
      windowCenterS,
      0,
      50,
      'high',
      true,
      optScratch,
      STEEP_CLIFF_SAMPLER,
    );
    expect(landRes.cacheHit).toBe(false);
    expect(landRes.visibleCount).toBeGreaterThan(20);

    // Trimmed lowercase frozen generator & non-finite atmosphere/star guards.
    expect(
      canyonSwiftsStaticSkipReason({ ...karstRing, generator: '  GLACIAL-ICECAP-V1  ' }, true),
    ).toBe('frozen-biome');
    expect(
      canyonSwiftsStaticSkipReason(
        { ...karstRing, atmosphere: { ...karstRing.atmosphere, density: Number.NaN } },
        true,
      ),
    ).toBe('airless');
    expect(
      canyonSwiftsStaticSkipReason(
        { ...karstRing, star: { ...karstRing.star, luminositySun: Number.NaN } },
        true,
      ),
    ).toBe('frozen-biome');
  });

  it('enforces strict 0-draw / 0-writeBuffer skips across all inactive, biome, altitude & night gates', async () => {
    const capture = makeMockDevice(true);
    const ring = debugRing();
    const pass = new CanyonSwiftsPass();
    pass.setHeightSampler(STEEP_CLIFF_SAMPLER);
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

    // 5. Frozen biome (glacial-icecap-v1)
    const glacial: RingSpec = { ...ring, generator: 'glacial-icecap-v1' };
    pass.setRing(glacial);
    assertSkipped(makeFrameCtx(capture, glacial), 'frozen-biome');

    // 6. Frigid star (luminositySun < 0.25)
    const frigid: RingSpec = { ...ring, star: { ...ring.star, luminositySun: 0.15 } };
    pass.setRing(frigid);
    assertSkipped(makeFrameCtx(capture, frigid), 'frozen-biome');

    // 7. Night
    pass.setRing(ring);
    pass.setDebugOverride({ sunVisible: 0.01, sunDirLocal: [0.2, 0.1, -0.3] });
    assertSkipped(makeFrameCtx(capture, ring), 'night');

    // 8. High altitude (AGL > 260 m)
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.3, 0.2, 0.92] });
    assertSkipped(makeFrameCtx(capture, ring, { camH: 350 }), 'high-altitude');

    // 9. No cliffs
    pass.setHeightSampler(FLAT_LOWLAND_SAMPLER);
    assertSkipped(makeFrameCtx(capture, ring, { camH: 45 }), 'no-cliffs');

    pass.destroy();
    expect(capture.destroyedBuffers).toBe(2);
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA viewport, standalone fallback & exact reducedMotion freeze', async () => {
    const capture = makeMockDevice(true);
    const ring: RingSpec = { ...debugRing(), generator: 'canyon-rift-v1' };
    const pass = new CanyonSwiftsPass();
    pass.setHeightSampler(STEEP_CLIFF_SAMPLER);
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

    // Standalone fallback when sharedColorPass is absent applies HiFi-TAA viewport and reuses #passDesc.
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
    expect(capture.standaloneViewports[0]).toEqual([0, 0, 640, 360]);

    pass.encode(
      makeFrameCtx(capture, ring, {
        width: 1280,
        height: 720,
        internalWidth: 640,
        internalHeight: 360,
        sharedColorPass: false,
        timeS: 44.4,
      }),
    );
    expect(capture.standalonePasses).toBe(2);
    expect(capture.standaloneDescs[0]).toBe(capture.standaloneDescs[1]);

    // Missing ctx.frameUniforms skips safely without allocating bind groups or drawing.
    const missingFuCtx = makeFrameCtx(capture, ring, { sharedColorPass: false });
    (missingFuCtx as { frameUniforms?: unknown }).frameUniforms = undefined;
    pass.encode(missingFuCtx);
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(capture.standalonePasses).toBe(2);

    // Coalesced sharedColorPass succeeds without standalone colorView/depthView/encoder.
    const coalescedOnlyCtx = makeFrameCtx(capture, ring, { sharedColorPass: true, hasDepth: true });
    (
      coalescedOnlyCtx as { colorView?: unknown; depthView?: unknown; encoder?: unknown }
    ).colorView = undefined;
    (coalescedOnlyCtx as { depthView?: unknown }).depthView = undefined;
    (coalescedOnlyCtx as { encoder?: unknown }).encoder = undefined;
    pass.encode(coalescedOnlyCtx);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);

    // Exact reducedMotion freeze writes CANYON_SWIFTS_FROZEN_TIME_S on frame 1 and skips
    // redundant buffer uploads (0 bytes) on unchanged subsequent frames.
    pass.setReducedMotion(true);
    const writesBeforeFrozen = capture.writeCalls.length;
    pass.encode(makeFrameCtx(capture, ring, { sharedColorPass: true, timeS: 100.5 }));
    expect(capture.writeCalls.length).toBe(writesBeforeFrozen + 1);
    const paramsA = capture.writeCalls[capture.writeCalls.length - 1]?.floats;
    expect(paramsA?.[0]).toBe(Math.fround(CANYON_SWIFTS_FROZEN_TIME_S));
    expect(paramsA?.[2]).toBe(Math.fround(CANYON_SWIFTS_HDR_CAP));
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);

    const writesAfterFrozenA = capture.writeCalls.length;
    pass.encode(makeFrameCtx(capture, ring, { sharedColorPass: true, timeS: 999.75 }));
    expect(capture.writeCalls.length).toBe(writesAfterFrozenA);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(1);

    // Coalesces cleanly with hasReadOnlyDepth: true even when hasDepth is false.
    pass.encode(
      makeFrameCtx(capture, ring, {
        sharedColorPass: true,
        hasDepth: false,
        hasReadOnlyDepth: true,
        timeS: 999.75,
      }),
    );
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);

    // Missing standalone views skip BEFORE packing or writeBuffer (0 writes, 0 draws).
    const writesBeforeMissing = capture.writeCalls.length;
    pass.encode(
      makeFrameCtx(capture, ring, {
        sharedColorPass: false,
        colorView: null,
        depthView: null,
        timeS: 1234.5,
      }),
    );
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(capture.writeCalls.length).toBe(writesBeforeMissing);

    expect(deviceHasShaderF16(capture.device)).toBe(true);
    expect(pass.stats.lastUsedF16).toBe(true);
    pass.destroy();
    expect(pass.stats.lastUsedF16).toBe(false);
    expect(pass.stats.lastUploadedBytes).toBe(0);
  });

  it('meets warm-frame CPU pack budget (< 0.15 ms/frame target, 10x CI guard)', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'karst-towers-v1' };
    const scratch = createCanyonSwiftsScratch();
    // Prime cell cache
    packCanyonSwiftsInto(ring, 1500, 0, 50, 'high', true, scratch, STEEP_CLIFF_SAMPLER);

    // Real budget: < 0.15 ms/frame (10x CI wall-clock guard = 1.5 ms/frame)
    const bench = await measureBudget(() => {
      packCanyonSwiftsInto(ring, 1500.25, 0, 50, 'high', true, scratch, STEEP_CLIFF_SAMPLER);
    });
    console.log(
      `cpu.canyon-swifts warm pack: ${bench.ms.toFixed(4)} ms raw (${bench.normalisedMs.toFixed(4)} ms norm, factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(1.5);
  });

  it('skips 0 draws on setSerenityGain(<= 0.005) and uploads distinct ring-native uniform tints per ring seed', async () => {
    const capture = makeMockDevice(true);
    const ringA: RingSpec = { ...debugRing(), seed: 101n, generator: 'karst-towers-v1' };
    const ringB: RingSpec = {
      ...ringA,
      seed: 999991n,
      star: { ...ringA.star, colorRGB: [1.18, 0.78, 0.56] },
    };
    const pass = new CanyonSwiftsPass();
    pass.setHeightSampler(STEEP_CLIFF_SAMPLER);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.35, 0.22, 0.88] });
    await pass.init(capture.device, ringA);

    pass.setSerenityGain(0, 0);
    pass.encode(makeFrameCtx(capture, ringA, { sharedColorPass: true, timeS: 10 }));
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(capture.writeCalls.length).toBe(0);

    pass.setSerenityGain(1, 1);
    pass.encode(makeFrameCtx(capture, ringA, { sharedColorPass: true, timeS: 10 }));
    expect(pass.stats.lastDrawCalls).toBe(1);

    pass.setRing(ringB);
    pass.encode(makeFrameCtx(capture, ringB, { sharedColorPass: true, timeS: 10 }));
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
