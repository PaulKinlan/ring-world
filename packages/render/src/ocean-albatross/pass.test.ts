// Deterministic Node tests for dynamic-soaring pelagic albatross
// (`?flags=ocean-albatross`, order 393 = PASS_ORDER.clouds + 83).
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
import defaultCreateOceanAlbatrossPass, {
  buildOceanAlbatrossShaderWgsl,
  createOceanAlbatrossPass,
  deviceHasShaderF16,
  flag,
  OCEAN_ALBATROSS_HDR_CAP,
  OCEAN_ALBATROSS_SHADER_F16_WGSL,
  OCEAN_ALBATROSS_SHADER_WGSL,
  OceanAlbatrossPass,
} from './pass.ts';
import {
  createOceanAlbatrossScratch,
  isOceanAlbatrossInOneillWindow,
  isOceanAlbatrossPosInOneillWindow,
  OCEAN_ALBATROSS_CAPS,
  OCEAN_ALBATROSS_FLAG,
  OCEAN_ALBATROSS_FROZEN_TIME_S,
  OCEAN_ALBATROSS_INSTANCE_FLOATS,
  OCEAN_ALBATROSS_MAX_AGL_M,
  OCEAN_ALBATROSS_PASS_ORDER,
  type OceanAlbatrossHeightSampler,
  oceanAlbatrossOneillBandPairCount,
  packOceanAlbatrossInto,
} from './placement.ts';

interface MockDeviceCapture {
  device: GPUDevice;
  writeCalls: Array<{ buffer: GPUBuffer; offset: number; floats: Float32Array }>;
  drawCalls: Array<{ v: number; i: number; coalesced: boolean }>;
  viewports: Array<[number, number, number, number]>;
  standalonePasses: number;
  destroyedBuffers: number;
  syncPipelineCalls: number;
}

function stripWgslComments(wgsl: string): string {
  return wgsl.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function makeMockDevice(
  hasF16 = false,
  opts?: { rejectAsyncPipeline?: boolean },
): MockDeviceCapture {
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
    syncPipelineCalls: 0,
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
    createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
      capture.syncPipelineCalls++;
      return { desc };
    },
    createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
      if (opts?.rejectAsyncPipeline) throw new Error('async pipeline rejected');
      return { desc };
    },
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
        }
      : undefined,
  };
  return ctx;
}

/** Open ocean pelagic basin (`h = -24 m <= -2.0 m`). */
const OPEN_OCEAN_SAMPLER: OceanAlbatrossHeightSampler = () => -24.0;

/** Dry continental land (`h = +35 m`, zero ocean). */
const DRY_LAND_SAMPLER: OceanAlbatrossHeightSampler = () => 35.0;

describe('OceanAlbatrossPass (?flags=ocean-albatross, order 393)', () => {
  it('auto-discovers behind ?flags=ocean-albatross at unused order 393 (PASS_ORDER.clouds + 83)', () => {
    expect(flag).toBe(OCEAN_ALBATROSS_FLAG);
    expect(OCEAN_ALBATROSS_PASS_ORDER).toBe(PASS_ORDER.clouds + 83);
    expect(OCEAN_ALBATROSS_PASS_ORDER).toBe(393);

    const discovered = [{ id: 'ocean-albatross', module: localPassModule }] satisfies PassEntry[];
    const entry = discovered.find((d) => d.id === 'ocean-albatross');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(OCEAN_ALBATROSS_FLAG);
    expect(entry?.module.default).toBe(defaultCreateOceanAlbatrossPass);
    const optPass = createOceanAlbatrossPass({ enabled: false, reducedMotion: true });
    expect(optPass).toBeInstanceOf(OceanAlbatrossPass);
    expect(optPass.enabled).toBe(false);
    expect(optPass.reducedMotion).toBe(true);
    expect(optPass.usingF16).toBe(false);

    const off = enabledPasses(discovered, new Set());
    expect(off.some((p) => p.id === 'ocean-albatross')).toBe(false);

    const on = enabledPasses(discovered, new Set([OCEAN_ALBATROSS_FLAG]));
    const inst = on.find((p) => p.id === 'ocean-albatross');
    expect(inst).toBeDefined();
    expect(inst?.module.default().order).toBe(393);
  });

  it('composes algebraic f32 and shader-f16 WGSL cleanly with Early-Z zero-discard, NaN-safe HDR clamp, zero pow/derivatives and valid smoothstep', () => {
    const f32Code = buildOceanAlbatrossShaderWgsl(false);
    const f16Code = buildOceanAlbatrossShaderWgsl(true);

    expect(f32Code).toBe(OCEAN_ALBATROSS_SHADER_WGSL);
    expect(f16Code).toBe(OCEAN_ALBATROSS_SHADER_F16_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');

    for (const src of [f32Code, f16Code]) {
      const code = stripWgslComments(src);
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).toContain('OA_HDR_CAP');
      expect(code).toContain('clampOceanAlbatrossHdr(');
      expect(code).not.toMatch(/\bdiscard\s*;/);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(code).not.toMatch(/\bmeta\b/);
      for (const m of code.matchAll(
        /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }
  });

  it('places deterministic pelagic albatross over open ocean (4-42 m), respects AGL <= 320 m & O’Neill -8 m glass exclusion', () => {
    const oceanRing: RingSpec = {
      ...debugRing(),
      generator: 'alpine-fjord-v1',
    };
    const scratchA = createOceanAlbatrossScratch();
    const scratchB = createOceanAlbatrossScratch();

    let probes = 0;
    const countingOcean: OceanAlbatrossHeightSampler = (r, s, u) => {
      probes++;
      return OPEN_OCEAN_SAMPLER(r, s, u);
    };

    const first = packOceanAlbatrossInto(
      oceanRing,
      1200,
      0,
      24,
      'high',
      true,
      scratchA,
      countingOcean,
    );
    expect(first.skipReason).toBe('none');
    expect(first.cacheHit).toBe(false);
    const firstVisibleCount = first.visibleCount;
    expect(firstVisibleCount).toBeGreaterThan(20);
    expect(firstVisibleCount).toBeLessThanOrEqual(OCEAN_ALBATROSS_CAPS.high);
    expect(probes).toBeGreaterThan(0);

    // Verify dynamic-soaring altitude envelope stays strictly within 4..42 m above ocean swells.
    for (let i = 0; i < firstVisibleCount; i++) {
      const meanAlt = scratchA.packed[i * OCEAN_ALBATROSS_INSTANCE_FLOATS + 2] ?? 0;
      const diveAmp = scratchA.packed[i * OCEAN_ALBATROSS_INSTANCE_FLOATS + 4] ?? 0;
      expect(meanAlt - diveAmp).toBeGreaterThanOrEqual(3.99);
      expect(meanAlt + diveAmp).toBeLessThanOrEqual(42.01);
    }

    // Warm frame performs 0 height probes, reuses preallocated result, and preserves bit-identical output.
    const probesBeforeWarm = probes;
    const warm = packOceanAlbatrossInto(
      oceanRing,
      1200,
      0,
      24,
      'high',
      true,
      scratchA,
      countingOcean,
    );
    expect(warm).toBe(first);
    expect(warm.cacheHit).toBe(true);
    expect(warm.visibleCount).toBe(firstVisibleCount);
    expect(probes).toBe(probesBeforeWarm);

    // Determinism across fresh scratch buffers.
    const second = packOceanAlbatrossInto(
      oceanRing,
      1200,
      0,
      24,
      'high',
      true,
      scratchB,
      OPEN_OCEAN_SAMPLER,
    );
    const secondVisibleCount = second.visibleCount;
    expect(secondVisibleCount).toBe(firstVisibleCount);
    expect(
      Array.from(scratchA.packed.subarray(0, firstVisibleCount * OCEAN_ALBATROSS_INSTANCE_FLOATS)),
    ).toEqual(
      Array.from(scratchB.packed.subarray(0, secondVisibleCount * OCEAN_ALBATROSS_INSTANCE_FLOATS)),
    );

    // Low quality tier strictly caps visible instances at OCEAN_ALBATROSS_CAPS.low.
    const lowRes = packOceanAlbatrossInto(
      oceanRing,
      1200,
      0,
      24,
      'low',
      true,
      scratchB,
      OPEN_OCEAN_SAMPLER,
    );
    expect(lowRes.visibleCount).toBeGreaterThan(0);
    expect(lowRes.visibleCount).toBeLessThanOrEqual(OCEAN_ALBATROSS_CAPS.low);

    // Dry land yields 0 seabirds ('no-ocean').
    const dry = packOceanAlbatrossInto(
      oceanRing,
      1200,
      0,
      45,
      'high',
      true,
      createOceanAlbatrossScratch(),
      DRY_LAND_SAMPLER,
    );
    expect(dry.visibleCount).toBe(0);
    expect(dry.skipReason).toBe('no-ocean');

    // AGL > 320 m fast-skips with 'high-altitude'.
    const highAlt = packOceanAlbatrossInto(
      oceanRing,
      1200,
      0,
      OCEAN_ALBATROSS_MAX_AGL_M + 20,
      'high',
      true,
      createOceanAlbatrossScratch(),
      OPEN_OCEAN_SAMPLER,
    );
    expect(highAlt.visibleCount).toBe(0);
    expect(highAlt.skipReason).toBe('high-altitude');

    // O'Neill Option B cylinder (even 6, odd 3, AND defaulted `oneill-banded-v1`) strictly excludes
    // recessed -8 m glass window strips at cell center, bird anchor AND ±glideSpanM!
    const circumferenceM = 20_480;
    const defB: RingSpec = {
      ...debugRing(),
      circumferenceM,
      radiusM: circumferenceM / (Math.PI * 2),
      widthM: 32_000,
      ends: 'caps',
      generator: 'oneill-banded-v1',
    };
    const optA: RingSpec = { ...defB, generator: 'ring-v1', bands: undefined };
    expect(oceanAlbatrossOneillBandPairCount(oceanRing)).toBe(0);
    expect(oceanAlbatrossOneillBandPairCount(optA)).toBe(0);
    expect(oceanAlbatrossOneillBandPairCount({ ...defB, bands: 1 })).toBe(0);
    expect(oceanAlbatrossOneillBandPairCount({ ...defB, bands: 3 })).toBe(3);
    expect(oceanAlbatrossOneillBandPairCount({ ...defB, bands: 6 })).toBe(3);
    expect(oceanAlbatrossOneillBandPairCount(defB)).toBe(3);

    for (const cylRing of [{ ...defB, bands: 6 }, { ...defB, bands: 3 }, defB] as RingSpec[]) {
      const circ = cylRing.circumferenceM;
      const winCenterS = (3 * circ) / 12;
      expect(
        isOceanAlbatrossPosInOneillWindow(cylRing, {
          ts0: 2,
          s: winCenterS - 2 * TILE_BASE_M,
          u: 0,
          h: 0,
        }),
      ).toBe(true);
      const cylScratch = createOceanAlbatrossScratch();
      let foundAnyLandWater = false;
      for (let step = 0; step < 12; step++) {
        const s = (step / 12) * circ;
        // Even with a sampler returning -8 m everywhere (like recessed O'Neill glass strips!),
        // zero birds may ever spawn on or glide across Option B window strips!
        const r = packOceanAlbatrossInto(cylRing, s, 0, 24, 'high', true, cylScratch, () => -8.0);
        if (r.visibleCount > 0) foundAnyLandWater = true;
        for (let i = 0; i < cylScratch.recordCount; i++) {
          const rec = cylScratch.records[i];
          if (!rec) continue;
          expect(isOceanAlbatrossInOneillWindow(cylRing, rec.absS)).toBe(false);
          expect(isOceanAlbatrossInOneillWindow(cylRing, rec.absS + rec.glideSpanM)).toBe(false);
          expect(isOceanAlbatrossInOneillWindow(cylRing, rec.absS - rec.glideSpanM)).toBe(false);
        }
      }
      expect(foundAnyLandWater).toBe(true);
    }

    // Switching Option A -> defaulted Option B at identical (s, u) invalidates cache cleanly
    const transScratch = createOceanAlbatrossScratch();
    const winCenterS = (3 * circumferenceM) / 12;
    expect(
      packOceanAlbatrossInto(optA, winCenterS, 0, 24, 'high', true, transScratch, () => -8.0)
        .visibleCount,
    ).toBeGreaterThan(10);
    const transRes = packOceanAlbatrossInto(
      defB,
      winCenterS,
      0,
      24,
      'high',
      true,
      transScratch,
      () => -8.0,
    );
    expect(transRes.cacheHit).toBe(false);
    expect(transRes.visibleCount).toBe(0);
  });

  it('enforces strict 0-draw / 0-writeBuffer skips across all arid/volcanic, altitude, night & inactive gates', async () => {
    const capture = makeMockDevice(true);
    const ring = debugRing();
    const pass = new OceanAlbatrossPass();
    pass.setHeightSampler(OPEN_OCEAN_SAMPLER);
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

    // 5. Arid & volcanic biomes
    for (const gen of [
      'desert-dunes-v1',
      'salt-flats-v1',
      'mesa-buttes-v1',
      'volcanic-caldera-v1',
    ]) {
      const arid: RingSpec = { ...ring, generator: gen };
      pass.setRing(arid);
      assertSkipped(makeFrameCtx(capture, arid), 'arid-biome');
    }

    // 6. Frigid star
    const frigid: RingSpec = { ...ring, star: { ...ring.star, luminositySun: 0.12 } };
    pass.setRing(frigid);
    assertSkipped(makeFrameCtx(capture, frigid), 'arid-biome');

    // 7. Zero ocean fraction
    const dryWorld: RingSpec = { ...ring, oceanFraction: 0.0 };
    pass.setRing(dryWorld);
    assertSkipped(makeFrameCtx(capture, dryWorld), 'no-ocean');

    // 8. Night / low sun (< 0.08 rad)
    pass.setRing(ring);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.999, 0.0, 0.04] });
    assertSkipped(makeFrameCtx(capture, ring), 'night');

    // 9. High altitude (AGL > 320 m)
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.3, 0.2, 0.92] });
    assertSkipped(makeFrameCtx(capture, ring, { camH: 380 }), 'high-altitude');

    // 10. No ocean (dry land)
    pass.setHeightSampler(DRY_LAND_SAMPLER);
    assertSkipped(makeFrameCtx(capture, ring, { camH: 45 }), 'no-ocean');

    pass.destroy();
    expect(capture.destroyedBuffers).toBe(2);
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA viewport, standalone fallback & exact reducedMotion freeze', async () => {
    const capture = makeMockDevice(true);
    const ring: RingSpec = { ...debugRing(), generator: 'alpine-fjord-v1' };
    const pass = new OceanAlbatrossPass();
    pass.setHeightSampler(OPEN_OCEAN_SAMPLER);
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
    expect(pass.usingF16).toBe(true);
    expect(pass.stats.lastUsedF16).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(0);
    expect(capture.viewports[0]).toEqual([0, 0, 640, 360]);
    expect(capture.drawCalls[0]).toEqual({ v: 6, i: pass.stats.lastVisibleCount, coalesced: true });
    expect(capture.standalonePasses).toBe(0);

    // Standalone fallback with HiFi-TAA dynres viewport when sharedColorPass is absent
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

    // Exact reducedMotion freeze writes OCEAN_ALBATROSS_FROZEN_TIME_S on transition and skips
    // redundant uploads on steady-state frames (exact 0 bytes uploaded!)
    pass.setReducedMotion(true);
    pass.encode(makeFrameCtx(capture, ring, { sharedColorPass: true, timeS: 100.5 }));
    const paramsA = capture.writeCalls[capture.writeCalls.length - 1]?.floats;
    expect(paramsA?.[0]).toBe(Math.fround(OCEAN_ALBATROSS_FROZEN_TIME_S));
    expect(paramsA?.[2]).toBe(Math.fround(OCEAN_ALBATROSS_HDR_CAP));
    const writesBeforeSteady = capture.writeCalls.length;
    pass.encode(makeFrameCtx(capture, ring, { sharedColorPass: true, timeS: 999.75 }));
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(capture.writeCalls.length).toBe(writesBeforeSteady);

    // Read-only depth sharedColorPass coalesces even when standalone colorView/depthView are omitted
    const baseRoCtx = makeFrameCtx(capture, ring, {
      sharedColorPass: true,
      hasDepth: false,
      timeS: 999.75,
    });
    const roCtx: HifiFrameContext = {
      ...baseRoCtx,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      sharedColorPass: baseRoCtx.sharedColorPass
        ? { ...baseRoCtx.sharedColorPass, hasReadOnlyDepth: true }
        : undefined,
    };
    pass.encode(roCtx);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.stats.lastUsedF16).toBe(false);

    // Async pipeline rejection falls back cleanly to createRenderPipeline
    const fbCapture = makeMockDevice(false, { rejectAsyncPipeline: true });
    expect(deviceHasShaderF16(fbCapture.device)).toBe(false);
    expect(deviceHasShaderF16(null)).toBe(false);
    const fbPass = createOceanAlbatrossPass({ heightSampler: OPEN_OCEAN_SAMPLER });
    await fbPass.init(fbCapture.device, ring);
    expect(fbCapture.syncPipelineCalls).toBe(1);
    expect(fbPass.usingF16).toBe(false);
    fbPass.destroy();
  });

  it('meets warm-frame CPU pack budget (< 0.15 ms/frame target, 10x CI guard)', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'alpine-fjord-v1' };
    const scratch = createOceanAlbatrossScratch();
    packOceanAlbatrossInto(ring, 1500, 0, 24, 'high', true, scratch, OPEN_OCEAN_SAMPLER);

    // Real budget: < 0.15 ms/frame (10x CI wall-clock guard = 1.5 ms/frame)
    const bench = await measureBudget(() => {
      packOceanAlbatrossInto(ring, 1500.25, 0, 24, 'high', true, scratch, OPEN_OCEAN_SAMPLER);
    });
    console.log(
      `cpu.ocean-albatross warm pack: ${bench.ms.toFixed(4)} ms raw (${bench.normalisedMs.toFixed(4)} ms norm, factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(1.5);
  });
});
