// Node unit tests for `MeadowFirefliesPass` (`?flags=meadow-fireflies`, order 308):
// verifies auto-discovery, deterministic placement, wrap-safety across s = 0 / C, warm-frame
// per-cell cache (0 probes), ocean/snowline/O'Neill Option B window-strip exclusion, fast-skips
// (airless, wrecked, high-altitude > 140 m, inactive), day vs night crossfade, WGSL structural
// guards (shader-f16 + f32, zero pow/derivatives), HiFi-TAA dynamic-resolution coalesced viewport,
// and Rule-9 CPU budget.
import { emptyViewState, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createMeadowFirefliesPass, {
  buildMeadowFirefliesShaderWgsl,
  deviceHasShaderF16,
  flag,
  MEADOW_FIREFLIES_HDR_CAP,
  MEADOW_FIREFLIES_SHADER_F16_WGSL,
  MEADOW_FIREFLIES_SHADER_WGSL,
  MeadowFirefliesPass,
} from './pass.ts';
import {
  computeDayFloraGain,
  computeFireflyGain,
  computeMeadowDaylight,
  computeMeadowSnowlineM,
  createMeadowFirefliesScratch,
  isMeadowInOneillWindow,
  isMeadowPosInOneillWindow,
  MEADOW_FIREFLIES_FLAG,
  MEADOW_FIREFLIES_INSTANCE_FLOATS,
  MEADOW_FIREFLIES_PASS_ORDER,
  meadowFirefliesOneillBandPairCount,
  meadowFirefliesSkipReason,
  packMeadowFirefliesInto,
  wrapMeadowFirefliesAbsS,
} from './placement.ts';

function bandedCylinderRing(): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

function makeMockDevice() {
  const calls: string[] = [];
  let viewports: number[][] = [];
  let scissors: number[][] = [];
  const makeBuffer = () => ({ destroy: () => calls.push('buf.destroy') }) as unknown as GPUBuffer;
  const passEnc = {
    setViewport: (...args: number[]) => viewports.push(args),
    setScissorRect: (...args: number[]) => scissors.push(args),
    setPipeline: () => calls.push('setPipeline'),
    setBindGroup: () => calls.push('setBindGroup'),
    draw: (v: number, i: number) => calls.push(`draw(${v},${i})`),
    end: () => calls.push('end'),
  } as unknown as GPURenderPassEncoder;

  const device = {
    features: new Set<string>(['shader-f16']),
    createShaderModule: () => ({}) as GPUShaderModule,
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
    createBuffer: makeBuffer,
    createBindGroup: () => ({}) as GPUBindGroup,
    queue: { writeBuffer: () => {} },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: () => {
      calls.push('beginRenderPass');
      return passEnc;
    },
  } as unknown as GPUCommandEncoder;

  return {
    device,
    encoder,
    passEnc,
    calls,
    getViewports: () => viewports,
    getScissors: () => scissors,
    reset() {
      calls.length = 0;
      viewports = [];
      scissors = [];
    },
  };
}

describe('MeadowFirefliesPass (Node)', () => {
  it('registers behind ?flags=meadow-fireflies at unused order 308 and validates WGSL invariants', () => {
    expect(flag).toBe(MEADOW_FIREFLIES_FLAG);
    expect(MEADOW_FIREFLIES_PASS_ORDER).toBe(PASS_ORDER.atmosphere + 8);
    expect(MEADOW_FIREFLIES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.atmosphere);
    expect(MEADOW_FIREFLIES_PASS_ORDER).toBeLessThan(PASS_ORDER.clouds);

    const pass = createMeadowFirefliesPass() as MeadowFirefliesPass;
    expect(pass.name).toBe('meadow-fireflies');
    expect(pass.order).toBe(308);

    const f32Wgsl = MEADOW_FIREFLIES_SHADER_WGSL;
    const f16Wgsl = MEADOW_FIREFLIES_SHADER_F16_WGSL;
    expect(f16Wgsl).toBe(buildMeadowFirefliesShaderWgsl(true));
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(MEADOW_FIREFLIES_HDR_CAP).toBe(2.4);

    for (const src of [f32Wgsl, f16Wgsl]) {
      const code = src.replace(/\/\/[^\n]*/g, '');
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).toContain('const MF_HDR_CAP: f32 = 2.4;');
      expect(code).toContain('fn mfClampHdr(');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(code).not.toContain('discard;');
      expect(code).not.toMatch(/\bmeta\s*:/);
      // Every numeric smoothstep(lo, hi, x) must satisfy lo < hi (no inverted WGSL smoothsteps).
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

  it('fast-skips airless, wrecked, high-altitude (>140 m AGL), and inactive states with 0 draws', () => {
    const ring = debugRing();
    expect(meadowFirefliesSkipReason(ring, 5, false)).toBe('inactive');
    expect(meadowFirefliesSkipReason({ ...ring, condition: 'wrecked' }, 5, true)).toBe('wrecked');
    expect(
      meadowFirefliesSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        5,
        true,
      ),
    ).toBe('airless');
    expect(meadowFirefliesSkipReason(ring, 145, true)).toBe('high-altitude');
    expect(meadowFirefliesSkipReason(ring, -25, true)).toBe('high-altitude');
    expect(meadowFirefliesSkipReason(ring, 2.5, true)).toBe('none');
  });

  it('transitions cleanly between twilight/night fireflies and daytime butterflies/pollen', () => {
    const night = computeMeadowDaylight(0.0, -0.2);
    const dusk = computeMeadowDaylight(0.7, 0.02);
    const noon = computeMeadowDaylight(1.0, 0.7);
    expect(night).toBe(0);
    expect(dusk).toBeGreaterThan(0);
    expect(dusk).toBeLessThan(0.45);
    expect(noon).toBe(1);

    expect(computeFireflyGain(night)).toBe(1);
    expect(computeDayFloraGain(night)).toBe(0);
    expect(computeFireflyGain(noon)).toBe(0);
    expect(computeDayFloraGain(noon)).toBe(1);

    const ring = debugRing();
    const scratch = createMeadowFirefliesScratch();
    const flatMeadow = () => 35;

    const nightCount = packMeadowFirefliesInto(ring, 1000, 0, night, flatMeadow, scratch);
    expect(nightCount).toBeGreaterThan(20);
    for (let i = 0; i < nightCount; i++) {
      const base = i * MEADOW_FIREFLIES_INSTANCE_FLOATS;
      expect(scratch.instances[base + 8]).toBe(0); // kind === firefly
      expect(scratch.instances[base + 10]).toBeGreaterThan(0.5);
    }

    // Warm cache hit on same cell does 0 probes!
    const dayCount = packMeadowFirefliesInto(ring, 1001, 0.5, noon, flatMeadow, scratch);
    expect(scratch.lastCacheHit).toBe(true);
    expect(scratch.lastProbeCount).toBe(0);
    expect(dayCount).toBeGreaterThan(20);
    for (let i = 0; i < dayCount; i++) {
      const base = i * MEADOW_FIREFLIES_INSTANCE_FLOATS;
      expect(scratch.instances[base + 8]).toBeGreaterThanOrEqual(1); // butterfly or pollen
      expect(scratch.instances[base + 11]).toBeGreaterThan(0.5);
    }
  });

  it('excludes ocean, high snow peaks, and O’Neill Option B window strips while remaining wrap-safe across s=0/C', () => {
    const ring = debugRing();
    const scratch = createMeadowFirefliesScratch();

    // Ocean (h = 0) and high snow (> snowline) -> 0 instances
    expect(packMeadowFirefliesInto(ring, 1000, 0, 0.0, () => 0.5, scratch)).toBe(0);
    const snowline = computeMeadowSnowlineM(ring);
    expect(packMeadowFirefliesInto(ring, 1000, 0, 0.0, () => snowline + 40, scratch)).toBe(0);

    // Wrap safety across s = 0 / C
    const sBefore = ring.circumferenceM - 4;
    const sAfter = 4;
    const nBefore = packMeadowFirefliesInto(ring, sBefore, 0, 0.0, () => 30, scratch);
    const nAfter = packMeadowFirefliesInto(ring, sAfter, 0, 0.0, () => 30, scratch);
    expect(nBefore).toBeGreaterThan(20);
    expect(nAfter).toBeGreaterThan(20);
    for (let i = 0; i < nBefore; i++) {
      const relS = scratch.instances[i * MEADOW_FIREFLIES_INSTANCE_FLOATS] ?? 0;
      expect(Math.abs(relS)).toBeLessThanOrEqual(84.5);
    }

    // O'Neill Option B (bands = 6 -> 3 land strips, 3 glass window strips).
    const cyl = bandedCylinderRing();
    const C = cyl.circumferenceM;
    // Period = C / 3; land strip 0 center = (1/12)*C, window strip 0 center = (3/12)*C.
    const landCenterS = C / 12;
    const windowCenterS = (3 * C) / 12;
    expect(isMeadowInOneillWindow(cyl, landCenterS)).toBe(false);
    expect(isMeadowInOneillWindow(cyl, windowCenterS)).toBe(true);

    const winCount = packMeadowFirefliesInto(cyl, windowCenterS, 0, 0.0, () => 35, scratch);
    const landCount = packMeadowFirefliesInto(cyl, landCenterS, 0, 0.0, () => 35, scratch);
    expect(winCount).toBe(0);
    expect(landCount).toBeGreaterThan(20);

    // Defaulted O'Neill Option B (`ends: 'caps'`, `generator: 'oneill-banded-v1'`, omitted/non-finite
    // `bands`) normalizes to 3 land+window pairs; odd `bands: 3` also normalizes to 3; Option A
    // (`bands: 1`) and open rings normalize to 0.
    const defaultedOptionB: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const oddOptionB: RingSpec = { ...cyl, bands: 3 };
    const optionA: RingSpec = { ...cyl, bands: 1, generator: 'oneill-banded-v1' };
    expect(meadowFirefliesOneillBandPairCount(cyl)).toBe(3);
    expect(meadowFirefliesOneillBandPairCount(oddOptionB)).toBe(3);
    expect(meadowFirefliesOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(meadowFirefliesOneillBandPairCount(optionA)).toBe(0);
    expect(meadowFirefliesOneillBandPairCount(ring)).toBe(0);
    expect(isMeadowInOneillWindow(defaultedOptionB, windowCenterS)).toBe(true);
    expect(isMeadowInOneillWindow(defaultedOptionB, landCenterS)).toBe(false);

    // Multi-tile `isMeadowPosInOneillWindow` resolves `absS(pos)` across `ts0 * TILE_BASE_M + s`.
    const tileIdx = Math.floor(windowCenterS / TILE_BASE_M);
    const tileRem = windowCenterS - tileIdx * TILE_BASE_M;
    expect(
      isMeadowPosInOneillWindow(defaultedOptionB, { ts0: tileIdx, s: tileRem, u: 0, h: 30 }),
    ).toBe(true);
    expect(isMeadowPosInOneillWindow(optionA, { ts0: tileIdx, s: tileRem, u: 0, h: 30 })).toBe(
      false,
    );

    // Cache invalidation when switching Option A -> defaulted Option B at the same coordinates.
    const cacheScratch = createMeadowFirefliesScratch();
    const optACount = packMeadowFirefliesInto(
      optionA,
      windowCenterS,
      0,
      0.0,
      () => 35,
      cacheScratch,
    );
    expect(optACount).toBeGreaterThan(20);
    const optBCount = packMeadowFirefliesInto(
      defaultedOptionB,
      windowCenterS,
      0,
      0.0,
      () => 35,
      cacheScratch,
    );
    expect(cacheScratch.lastCacheHit).toBe(false);
    expect(optBCount).toBe(0);
  });

  it('coalesces into sharedColorPass with HiFi-TAA internal viewport and meets CPU pack budget', async () => {
    const ring = debugRing();
    const mock = makeMockDevice();
    const pass = new MeadowFirefliesPass();
    pass.setHeightSampler(() => 30);
    pass.setDebugOverride({ sunVisible: 0, sunDirZ: -0.2 });
    await pass.init(mock.device, ring);

    const view = emptyViewState();
    view.s = 1200;
    view.u = 0;
    view.h = 32;

    const ctx: HifiFrameContext = {
      device: mock.device,
      encoder: mock.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 1200, u: 0, h: 0 },
      ring,
      timeS: 12,
      quality: 'high',
      width: 1920,
      height: 1080,
      targets: {
        internalWidth: 640,
        internalHeight: 360,
        outputWidth: 1920,
        outputHeight: 1080,
        views: {},
        textures: {},
        requestDepthCopy() {},
      },
      sharedColorPass: {
        encoder: mock.passEnc,
        hasDepth: true,
        hasReadOnlyDepth: false,
      },
    };

    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(mock.calls).not.toContain('beginRenderPass');
    expect(mock.getViewports()).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(mock.getScissors()).toEqual([[0, 0, 640, 360]]);

    // Second frame inside same cell hits cache (0 probes)
    mock.reset();
    pass.encode(ctx);
    expect(pass.stats.lastCacheHit).toBe(true);
    expect(pass.stats.lastBindGroupRebuilds).toBe(1);

    // Coalesced path also accepts hasReadOnlyDepth: true
    mock.reset();
    pass.encode({
      ...ctx,
      sharedColorPass: { encoder: mock.passEnc, hasDepth: false, hasReadOnlyDepth: true },
    } as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(mock.getViewports()).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(mock.getScissors()).toEqual([[0, 0, 640, 360]]);

    // Standalone fallback applies HiFi-TAA internal 640x360 viewport & scissor
    mock.reset();
    pass.encode({ ...ctx, sharedColorPass: undefined } as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(mock.calls).toContain('beginRenderPass');
    expect(mock.getViewports()).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(mock.getScissors()).toEqual([[0, 0, 640, 360]]);

    // Missing frameUniforms / colorView fast-skips safely without throwing
    mock.reset();
    pass.encode({ ...ctx, frameUniforms: undefined as unknown as GPUBuffer });
    expect(pass.stats.lastDrawCalls).toBe(0);
    pass.encode({
      ...ctx,
      sharedColorPass: undefined,
      colorView: undefined as unknown as GPUTextureView,
    } as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(0);

    // High-altitude fast-skip (> 140 m AGL) -> 0 draws
    mock.reset();
    view.h = 220;
    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('high-altitude');

    // Rule-9 CPU pack budget on warm frame (< 0.25 ms real / 2.5 ms CI 10x)
    const scratch = createMeadowFirefliesScratch();
    const flatMeadow = () => 30;
    packMeadowFirefliesInto(ring, 1200, 0, 0.0, flatMeadow, scratch);
    const bench = await measureBudget(() => {
      packMeadowFirefliesInto(ring, 1200.25, 0, 0.0, flatMeadow, scratch);
    });
    console.log(
      `[meadow-fireflies] CPU warm pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    // Real budget < 0.25 ms; 10x CI cap = 2.5 ms.
    expect(bench.normalisedMs).toBeLessThan(2.5);

    pass.destroy();
  });

  it('skips GPU buffer writes when standalone render targets are incomplete and falls back cleanly on async pipeline failure', async () => {
    const ring = debugRing();
    const mock = makeMockDevice();
    let syncCreated = 0;
    const asyncFailDevice = {
      ...mock.device,
      createRenderPipeline: () => {
        syncCreated++;
        return {} as GPURenderPipeline;
      },
      createRenderPipelineAsync: async () => {
        throw new Error('async pipeline unavailable');
      },
    } as unknown as GPUDevice;

    const writeSpy = vi.spyOn(asyncFailDevice.queue, 'writeBuffer');
    const pass = new MeadowFirefliesPass();
    pass.setHeightSampler(() => 30);
    pass.setDebugOverride({ sunVisible: 0, sunDirZ: -0.2 });
    await pass.init(asyncFailDevice, ring);
    expect(syncCreated).toBe(1);

    const view = emptyViewState();
    view.s = 1200;
    view.u = 0;
    view.h = 32;

    const baseCtx: HifiFrameContext = {
      device: asyncFailDevice,
      encoder: { beginRenderPass: undefined } as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 1200, u: 0, h: 0 },
      ring,
      timeS: 12,
      quality: 'high',
      width: 1920,
      height: 1080,
    };

    pass.encode(baseCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-meadow');
    expect(writeSpy).not.toHaveBeenCalled();

    pass.encode({
      ...baseCtx,
      sharedColorPass: { encoder: mock.passEnc, hasDepth: true, hasReadOnlyDepth: false },
    } as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(writeSpy).toHaveBeenCalled();

    expect(buildMeadowFirefliesShaderWgsl(true)).not.toContain('discard;');
    expect(MEADOW_FIREFLIES_SHADER_WGSL).not.toContain('discard;');
    expect(MEADOW_FIREFLIES_SHADER_WGSL).toContain('@interpolate(flat) traits');
    pass.destroy();
  });

  it('exposes options/f16 getters, resets f16 state on destroy, and clears standalone views even when end() throws', async () => {
    const ring = debugRing();
    const mock = makeMockDevice();
    const f32Device = { ...mock.device, features: new Set<string>() } as unknown as GPUDevice;
    expect(deviceHasShaderF16(mock.device)).toBe(true);
    expect(deviceHasShaderF16(f32Device)).toBe(false);
    expect(deviceHasShaderF16(null)).toBe(false);

    const pass = createMeadowFirefliesPass({
      enabled: false,
      reducedMotion: true,
      heightSampler: () => 30,
    });
    expect(pass.enabled).toBe(false);
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    pass.setEnabled(true);
    pass.setReducedMotion(false);
    pass.setDebugOverride({ sunVisible: 0, sunDirZ: -0.2 });
    await pass.init(mock.device, ring);
    expect(pass.usingF16).toBe(true);

    const view = emptyViewState();
    view.s = 1200;
    view.u = 0;
    view.h = 32;

    const throwingPassEnc = {
      ...mock.passEnc,
      end: () => {
        throw new Error('simulated rp.end() error');
      },
    } as unknown as GPURenderPassEncoder;
    const throwingEncoder = {
      beginRenderPass: () => throwingPassEnc,
    } as unknown as GPUCommandEncoder;

    const ctx: HifiFrameContext = {
      device: mock.device,
      encoder: throwingEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 1200, u: 0, h: 0 },
      ring,
      timeS: 12,
      quality: 'high',
      width: 1280,
      height: 720,
    };

    expect(() => pass.encode(ctx)).toThrow('simulated rp.end() error');

    // Subsequent clean encode succeeds and sets lastUsedF16 = true.
    pass.encode({ ...ctx, encoder: mock.encoder });
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.lastUsedF16).toBe(true);

    // Destroy resets both usingF16 and lastUsedF16 cleanly.
    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
  });

  it('hardens WGSL finiteness, overflow-safe wrapping, negative timeS, f16 fallback, and steady-frame upload dedup', async () => {
    for (const src of [MEADOW_FIREFLIES_SHADER_WGSL, MEADOW_FIREFLIES_SHADER_F16_WGSL]) {
      const code = src.replace(/\/\/[^\n]*/g, '');
      expect(code).not.toMatch(/\bnormalize\s*\(/);
      expect(code).not.toMatch(/\b([A-Za-z_]\w*(?:\.[xyzwrgba]+)?)\s*==\s*\1\b/);
      expect(code).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(code).toContain('MF_HDR_CAP / max(peak, 1e-6)');
    }

    const hugeWrap = wrapMeadowFirefliesAbsS({ ts0: 5 * 2 ** 1018, s: 77.25 }, 20_480);
    expect(Number.isFinite(hugeWrap)).toBe(true);
    expect(hugeWrap).toBeGreaterThanOrEqual(0);
    expect(hugeWrap).toBeLessThan(20_480);
    expect(Object.is(wrapMeadowFirefliesAbsS({ ts0: 0, s: -0 }, 20_480), 0)).toBe(true);
    expect(
      meadowFirefliesSkipReason({ ...debugRing(), condition: ' WRECKED ' as 'wrecked' }, 5),
    ).toBe('wrecked');

    const ring = debugRing();
    const mock = makeMockDevice();
    let f16Rejected = false;
    const writes: Float32Array[] = [];
    const fallbackDevice = {
      ...mock.device,
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        if (desc.code.includes('enable f16;')) {
          f16Rejected = true;
          throw new Error('f16 unsupported');
        }
        return {} as GPUShaderModule;
      },
      queue: {
        writeBuffer: (_buf: GPUBuffer, _off: number, data: Float32Array) => {
          writes.push(new Float32Array(data));
        },
      },
    } as unknown as GPUDevice;

    const pass = new MeadowFirefliesPass({ heightSampler: () => 30 });
    pass.setDebugOverride({ sunVisible: 0, sunDirZ: -0.2 });
    await pass.init(fallbackDevice, ring);
    expect(f16Rejected).toBe(true);
    expect(pass.usingF16).toBe(false);

    const view = emptyViewState();
    view.s = 1200;
    view.u = 0;
    view.h = 32;
    const ctx: HifiFrameContext = {
      device: fallbackDevice,
      encoder: mock.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 1200, u: 0, h: 0 },
      ring,
      timeS: -10.5,
      quality: 'high',
      width: 1280,
      height: 720,
    };

    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    // Negative timeS wraps cleanly into [0, 2048) via floorMod instead of negative remainder.
    expect(writes[0]?.[0]).toBeGreaterThanOrEqual(0);
    expect(writes[0]?.[0]).toBeLessThan(2048);
    const firstWriteCount = writes.length;

    // Identical steady frame deduplicates BOTH params and instance uploads (0 bytes uploaded).
    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writes.length).toBe(firstWriteCount);
    pass.destroy();
  });
});
