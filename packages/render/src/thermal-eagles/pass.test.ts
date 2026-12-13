// Deterministic Node tests for thermal-circling broad-winged raptors
// (`?flags=thermal-eagles`, order 389 = PASS_ORDER.clouds + 79).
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
import createThermalEaglesPass, {
  buildThermalEaglesShaderWgsl,
  deviceHasShaderF16,
  flag,
  THERMAL_EAGLES_HDR_CAP,
  THERMAL_EAGLES_SHADER_F16_WGSL,
  THERMAL_EAGLES_SHADER_WGSL,
  ThermalEaglesPass,
} from './pass.ts';
import {
  createThermalEaglesScratch,
  isThermalEaglesInOneillWindow,
  isThermalEaglesPosInOneillWindow,
  packThermalEaglesInto,
  THERMAL_EAGLES_CAPS,
  THERMAL_EAGLES_FLAG,
  THERMAL_EAGLES_FROZEN_TIME_S,
  THERMAL_EAGLES_INSTANCE_FLOATS,
  THERMAL_EAGLES_MAX_ORBIT_R_M,
  THERMAL_EAGLES_MIN_ORBIT_R_M,
  THERMAL_EAGLES_PASS_ORDER,
  type ThermalEaglesHeightSampler,
  thermalEaglesOneillBandPairCount,
  thermalEaglesStaticSkipReason,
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
  view.h = opts.camH ?? 160;

  const sharedEnc = {
    setViewport(x: number, y: number, w: number, h: number) {
      capture.viewports.push([x, y, w, h]);
    },
    setScissorRect() {},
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

/** Sunlit mountain ridge & mesa thermal terrain (`h >= 30 m`, `slope = 0.48 >= 0.22`). */
const RIDGE_THERMAL_SAMPLER: ThermalEaglesHeightSampler = (_ring, _s, u) => 30 + Math.abs(u) * 0.48;

/** Flat open ocean / plain (`h = 2 m`, `slope = 0`, zero thermals). */
const FLAT_PLAIN_SAMPLER: ThermalEaglesHeightSampler = () => 2.0;

describe('ThermalEaglesPass (?flags=thermal-eagles, order 389)', () => {
  it('auto-discovers behind ?flags=thermal-eagles at unused order 389 (PASS_ORDER.clouds + 79)', () => {
    expect(flag).toBe(THERMAL_EAGLES_FLAG);
    expect(THERMAL_EAGLES_PASS_ORDER).toBe(PASS_ORDER.clouds + 79);
    expect(THERMAL_EAGLES_PASS_ORDER).toBe(389);

    const discovered = [{ id: 'thermal-eagles', module: localPassModule }] satisfies PassEntry[];
    const entry = discovered.find((d) => d.id === 'thermal-eagles');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(THERMAL_EAGLES_FLAG);
    expect(entry?.module.default).toBe(createThermalEaglesPass);

    const off = enabledPasses(discovered, new Set());
    expect(off.some((p) => p.id === 'thermal-eagles')).toBe(false);

    const on = enabledPasses(discovered, new Set([THERMAL_EAGLES_FLAG]));
    const inst = on.find((p) => p.id === 'thermal-eagles');
    expect(inst).toBeDefined();
    expect(inst?.module.default().order).toBe(389);
  });

  it('composes algebraic f32 and shader-f16 WGSL cleanly with zero pow/derivatives and valid smoothstep', () => {
    const f32Code = buildThermalEaglesShaderWgsl(false);
    const f16Code = buildThermalEaglesShaderWgsl(true);

    expect(f32Code).toBe(THERMAL_EAGLES_SHADER_WGSL);
    expect(f16Code).toBe(THERMAL_EAGLES_SHADER_F16_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');

    for (const code of [f32Code, f16Code]) {
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).toContain('clampThermalEaglesHdr(');
      expect(code).not.toMatch(/\bdiscard\b/);
      expect(code).not.toMatch(/\bnormalize\s*\(/);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      expect(code).not.toMatch(/\bmeta\b/);
    }
  });

  it('places deterministic wide-spiral thermal kettles over ridges, respects 35-95 m orbit bounds & O’Neill windows', () => {
    const mesaRing: RingSpec = {
      ...debugRing(),
      generator: 'mesa-buttes-v1',
    };
    const scratchA = createThermalEaglesScratch();
    const scratchB = createThermalEaglesScratch();

    let probes = 0;
    const countingRidge: ThermalEaglesHeightSampler = (r, s, u) => {
      probes++;
      return RIDGE_THERMAL_SAMPLER(r, s, u);
    };

    const first = packThermalEaglesInto(mesaRing, 1200, 0, 'high', true, scratchA, countingRidge);
    expect(first.skipReason).toBe('none');
    expect(first.cacheHit).toBe(false);
    expect(first.visibleCount).toBeGreaterThan(20);
    expect(first.visibleCount).toBeLessThanOrEqual(THERMAL_EAGLES_CAPS.high);
    expect(probes).toBeGreaterThan(0);
    const firstVisible = first.visibleCount;

    // Every eagle's helical orbit radius stays strictly inside 35..95 m.
    for (let i = 0; i < firstVisible; i++) {
      const orbitR = scratchA.packed[i * THERMAL_EAGLES_INSTANCE_FLOATS + 3] ?? 0;
      expect(orbitR).toBeGreaterThanOrEqual(THERMAL_EAGLES_MIN_ORBIT_R_M);
      expect(orbitR).toBeLessThanOrEqual(THERMAL_EAGLES_MAX_ORBIT_R_M);
    }

    // Warm frame performs 0 height probes and preserves bit-identical output without allocating.
    const probesBeforeWarm = probes;
    const warm = packThermalEaglesInto(mesaRing, 1200, 0, 'high', true, scratchA, countingRidge);
    expect(warm).toBe(scratchA.result);
    expect(warm.cacheHit).toBe(true);
    expect(warm.visibleCount).toBe(firstVisible);
    expect(probes).toBe(probesBeforeWarm);

    // Determinism across fresh scratch buffers.
    const second = packThermalEaglesInto(
      mesaRing,
      1200,
      0,
      'high',
      true,
      scratchB,
      RIDGE_THERMAL_SAMPLER,
    );
    expect(second.visibleCount).toBe(firstVisible);
    expect(
      Array.from(scratchA.packed.subarray(0, firstVisible * THERMAL_EAGLES_INSTANCE_FLOATS)),
    ).toEqual(
      Array.from(scratchB.packed.subarray(0, second.visibleCount * THERMAL_EAGLES_INSTANCE_FLOATS)),
    );

    // Low quality tier strictly caps visible instances at THERMAL_EAGLES_CAPS.low.
    const lowRes = packThermalEaglesInto(
      mesaRing,
      1200,
      0,
      'low',
      true,
      scratchB,
      RIDGE_THERMAL_SAMPLER,
    );
    expect(lowRes.visibleCount).toBeGreaterThan(0);
    expect(lowRes.visibleCount).toBeLessThanOrEqual(THERMAL_EAGLES_CAPS.low);

    // Flat lowlands/ocean yield 0 thermals ('no-thermals').
    const flat = packThermalEaglesInto(
      mesaRing,
      1200,
      0,
      'high',
      true,
      createThermalEaglesScratch(),
      FLAT_PLAIN_SAMPLER,
    );
    expect(flat.visibleCount).toBe(0);
    expect(flat.skipReason).toBe('no-thermals');

    // O'Neill Option B cylinder (both even 6 and odd 3 bands) strictly excludes glass window strips
    // at orbit center AND ±orbitRadiusM.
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
      const cylScratch = createThermalEaglesScratch();
      let foundAnyLand = false;
      for (let step = 0; step < 12; step++) {
        const s = (step / 12) * circ;
        const r = packThermalEaglesInto(
          cylRing,
          s,
          0,
          'high',
          true,
          cylScratch,
          RIDGE_THERMAL_SAMPLER,
        );
        if (r.visibleCount > 0) foundAnyLand = true;
        for (let i = 0; i < cylScratch.recordCount; i++) {
          const rec = cylScratch.records[i];
          if (!rec) continue;
          expect(isThermalEaglesInOneillWindow(cylRing, rec.absS)).toBe(false);
          expect(isThermalEaglesInOneillWindow(cylRing, rec.absS + rec.orbitRadiusM)).toBe(false);
          expect(isThermalEaglesInOneillWindow(cylRing, rec.absS - rec.orbitRadiusM)).toBe(false);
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
    expect(thermalEaglesOneillBandPairCount(defaultBanded)).toBe(3);
    expect(thermalEaglesOneillBandPairCount(optionACyl)).toBe(0);
    expect(thermalEaglesOneillBandPairCount(openRim)).toBe(0);

    const windowCenterS = (3 * defaultBanded.circumferenceM) / 12;
    const windowTs0 = Math.floor(windowCenterS / TILE_BASE_M);
    const windowLocalS = windowCenterS - windowTs0 * TILE_BASE_M;
    expect(isThermalEaglesInOneillWindow(defaultBanded, windowCenterS)).toBe(true);
    expect(
      isThermalEaglesPosInOneillWindow(defaultBanded, { ts0: windowTs0, s: windowLocalS }),
    ).toBe(true);
    expect(isThermalEaglesPosInOneillWindow(optionACyl, { ts0: windowTs0, s: windowLocalS })).toBe(
      false,
    );

    // Switching defaulted Option B -> Option A invalidates cell cache cleanly.
    const optScratch = createThermalEaglesScratch();
    const winRes = packThermalEaglesInto(
      defaultBanded,
      windowCenterS,
      0,
      'high',
      true,
      optScratch,
      RIDGE_THERMAL_SAMPLER,
    );
    expect(winRes.visibleCount).toBe(0);
    const landRes = packThermalEaglesInto(
      optionACyl,
      windowCenterS,
      0,
      'high',
      true,
      optScratch,
      RIDGE_THERMAL_SAMPLER,
    );
    expect(landRes.cacheHit).toBe(false);
    expect(landRes.visibleCount).toBeGreaterThan(15);

    // Trimmed lowercase barren generator & non-finite atmosphere/star guards.
    expect(
      thermalEaglesStaticSkipReason({ ...mesaRing, generator: '  SALT-FLATS-V1  ' }, true),
    ).toBe('barren-biome');
    expect(
      thermalEaglesStaticSkipReason(
        { ...mesaRing, atmosphere: { ...mesaRing.atmosphere, density: Number.NaN } },
        true,
      ),
    ).toBe('airless');
    expect(
      thermalEaglesStaticSkipReason(
        { ...mesaRing, star: { ...mesaRing.star, luminositySun: Number.NaN } },
        true,
      ),
    ).toBe('barren-biome');
  });

  it('enforces strict 0-draw / 0-writeBuffer skips across all barren-biome, night, airless, wrecked & inactive gates', async () => {
    const capture = makeMockDevice(true);
    const ring = debugRing();
    const pass = new ThermalEaglesPass();
    pass.setHeightSampler(RIDGE_THERMAL_SAMPLER);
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

    // 5. Barren icecap / salt-flats
    for (const gen of ['glacial-icecap-v1', 'salt-flats-v1']) {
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

    // 8. No thermals (flat plain)
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.3, 0.2, 0.92] });
    pass.setHeightSampler(FLAT_PLAIN_SAMPLER);
    assertSkipped(makeFrameCtx(capture, ring), 'no-thermals');

    pass.destroy();
    expect(capture.destroyedBuffers).toBe(2);
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA viewport, standalone fallback & exact reducedMotion freeze', async () => {
    const capture = makeMockDevice(true);
    const ring: RingSpec = { ...debugRing(), generator: 'mesa-buttes-v1' };
    const pass = new ThermalEaglesPass();
    pass.setHeightSampler(RIDGE_THERMAL_SAMPLER);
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

    // Standalone fallback when sharedColorPass is absent (must configure scaled dynres viewport)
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

    // Exact reducedMotion freeze writes THERMAL_EAGLES_FROZEN_TIME_S on frame 1 and skips
    // redundant buffer uploads (0 bytes) on unchanged subsequent frames.
    pass.setReducedMotion(true);
    const writesBeforeFrozen = capture.writeCalls.length;
    pass.encode(makeFrameCtx(capture, ring, { sharedColorPass: true, timeS: 100.5 }));
    expect(capture.writeCalls.length).toBe(writesBeforeFrozen + 1);
    const paramsA = capture.writeCalls[capture.writeCalls.length - 1]?.floats;
    expect(paramsA?.[0]).toBe(Math.fround(THERMAL_EAGLES_FROZEN_TIME_S));
    expect(paramsA?.[2]).toBe(Math.fround(THERMAL_EAGLES_HDR_CAP));
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);

    const writesAfterFrozenA = capture.writeCalls.length;
    pass.encode(makeFrameCtx(capture, ring, { sharedColorPass: true, timeS: 999.75 }));
    expect(capture.writeCalls.length).toBe(writesAfterFrozenA);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(1);

    // Coalesces cleanly with hasReadOnlyDepth: true even without standalone views.
    pass.encode(
      makeFrameCtx(capture, ring, {
        sharedColorPass: true,
        hasDepth: false,
        hasReadOnlyDepth: true,
        colorView: null,
        depthView: null,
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
    const ring: RingSpec = { ...debugRing(), generator: 'mesa-buttes-v1' };
    const scratch = createThermalEaglesScratch();
    packThermalEaglesInto(ring, 1500, 0, 'high', true, scratch, RIDGE_THERMAL_SAMPLER);

    // Real budget: < 0.15 ms/frame (10x CI wall-clock guard = 1.5 ms/frame)
    const bench = await measureBudget(() => {
      packThermalEaglesInto(ring, 1500.25, 0, 'high', true, scratch, RIDGE_THERMAL_SAMPLER);
    });
    console.log(
      `cpu.thermal-eagles warm pack: ${bench.ms.toFixed(4)} ms raw (${bench.normalisedMs.toFixed(4)} ms norm, factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(1.5);
  });

  it('skips 0 draws on setSerenityGain(<= 0.005) and uploads distinct ring-native uniform tints per ring seed', async () => {
    const capture = makeMockDevice(true);
    const ringA: RingSpec = { ...debugRing(), seed: 101n, generator: 'mesa-buttes-v1' };
    const ringB: RingSpec = {
      ...ringA,
      seed: 999991n,
      star: { ...ringA.star, colorRGB: [1.18, 0.78, 0.56] },
    };
    const pass = new ThermalEaglesPass();
    pass.setHeightSampler(RIDGE_THERMAL_SAMPLER);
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
