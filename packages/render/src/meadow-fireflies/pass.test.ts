// Node unit tests for `MeadowFirefliesPass` (`?flags=meadow-fireflies`, order 308):
// verifies auto-discovery, deterministic placement, wrap-safety across s = 0 / C, warm-frame
// per-cell cache (0 probes), ocean/snowline/O'Neill Option B window-strip exclusion, fast-skips
// (airless, wrecked, high-altitude > 140 m, inactive), day vs night crossfade, WGSL structural
// guards (shader-f16 + f32, zero pow/derivatives), HiFi-TAA dynamic-resolution coalesced viewport,
// and Rule-9 CPU budget.
import { emptyViewState, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createMeadowFirefliesPass, {
  buildMeadowFirefliesShaderWgsl,
  flag,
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
  MEADOW_FIREFLIES_FLAG,
  MEADOW_FIREFLIES_INSTANCE_FLOATS,
  MEADOW_FIREFLIES_PASS_ORDER,
  meadowFirefliesSkipReason,
  packMeadowFirefliesInto,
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
    const f16Wgsl = buildMeadowFirefliesShaderWgsl(true);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f32Wgsl).toContain('cylinderCamRelPos(');
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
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
});
