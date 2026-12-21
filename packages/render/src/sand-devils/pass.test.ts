// Node unit tests for `SandDevilsPass` (`?flags=sand-devils`, order 306):
// verifies auto-discovery, WGSL invariants (`shader-f16` + `f32`, zero pow/derivatives),
// fast-skips (`inactive`, `airless`, `wrecked`, `night` daylight < 0.30), midland basin
// `[18 m, ceilingM]` vs ocean & alpine snow exclusion, wrap-safety across `s = 0 / C`,
// O'Neill Option B window-strip exclusion, HiFi-TAA `640×360` coalesced viewport, warm-frame
// `0`-probe per-cell cache, and Rule-9 CPU pack budget.
import { emptyViewState, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createSandDevilsPass, {
  buildSandDevilsShaderWgsl,
  flag,
  SAND_DEVILS_SHADER_F16_WGSL,
  SAND_DEVILS_SHADER_WGSL,
  SandDevilsPass,
} from './pass.ts';
import {
  computeSandBasinCeilingM,
  computeSandDaylight,
  createSandDevilsScratch,
  isSandInOneillWindow,
  packSandDevilsInto,
  SAND_DEVILS_FLAG,
  SAND_DEVILS_INSTANCE_FLOATS,
  SAND_DEVILS_PASS_ORDER,
  sandDevilsSkipReason,
  wrapSandDevilsAbsS,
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

describe('SandDevilsPass (Node)', () => {
  it('registers behind ?flags=sand-devils at unused order 306 and validates WGSL invariants', () => {
    expect(flag).toBe(SAND_DEVILS_FLAG);
    expect(SAND_DEVILS_PASS_ORDER).toBe(PASS_ORDER.atmosphere + 6);
    expect(SAND_DEVILS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.atmosphere);
    expect(SAND_DEVILS_PASS_ORDER).toBeLessThan(PASS_ORDER.clouds);

    const pass = createSandDevilsPass() as SandDevilsPass;
    expect(pass.name).toBe('sand-devils');
    expect(pass.order).toBe(306);

    const f32Wgsl = SAND_DEVILS_SHADER_WGSL;
    const f16Wgsl = buildSandDevilsShaderWgsl(true);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f32Wgsl).toContain('cylinderCamRelPos(');
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
  });

  it('fast-skips inactive, airless, wrecked, and night (daylight < 0.30) states with 0 draws', () => {
    const ring = debugRing();
    expect(sandDevilsSkipReason(ring, 0.9, false)).toBe('inactive');
    expect(sandDevilsSkipReason({ ...ring, condition: 'wrecked' }, 0.9, true)).toBe('wrecked');
    expect(
      sandDevilsSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        0.9,
        true,
      ),
    ).toBe('airless');
    expect(sandDevilsSkipReason(ring, 0.0, true)).toBe('night');
    expect(sandDevilsSkipReason(ring, 0.25, true)).toBe('night');
    expect(sandDevilsSkipReason(ring, 0.85, true)).toBe('none');
    expect(computeSandDaylight(0, -0.2)).toBe(0);
    expect(computeSandDaylight(1, 0.7)).toBe(1);
  });

  it('spawns vortices and sand veils strictly in warm midland basins, excluding ocean, snow, and Option B windows', () => {
    const ring = debugRing();
    const scratch = createSandDevilsScratch();
    const dryBasin = () => 75;
    const ceiling = computeSandBasinCeilingM(ring);

    // Ocean (0 m), coastal lowland (10 m), and alpine snow (> ceiling) -> 0 instances
    expect(packSandDevilsInto(ring, 2000, 0, () => 0, scratch)).toBe(0);
    expect(packSandDevilsInto(ring, 2000, 0, () => 10, scratch)).toBe(0);
    expect(packSandDevilsInto(ring, 2000, 0, () => ceiling + 50, scratch)).toBe(0);

    // Sunbaked dry basin (75 m) -> both vortices (kind 0, 18..65 m) and sand veils (kind 1)
    const count = packSandDevilsInto(ring, 2000, 0, dryBasin, scratch);
    expect(count).toBeGreaterThan(15);
    let vortices = 0;
    let veils = 0;
    for (let i = 0; i < count; i++) {
      const base = i * SAND_DEVILS_INSTANCE_FLOATS;
      const heightM = scratch.instances[base + 3] ?? 0;
      const kind = scratch.instances[base + 8] ?? 0;
      if (kind < 0.5) {
        vortices++;
        expect(heightM).toBeGreaterThanOrEqual(18);
        expect(heightM).toBeLessThanOrEqual(65);
      } else {
        veils++;
        expect(heightM).toBeGreaterThanOrEqual(7);
        expect(heightM).toBeLessThanOrEqual(15);
      }
    }
    expect(vortices).toBeGreaterThan(5);
    expect(veils).toBeGreaterThan(3);

    // Warm cache hit in same 180 m cell does 0 probes
    const countSame = packSandDevilsInto(ring, 2000, 0, dryBasin, scratch);
    expect(scratch.lastCacheHit).toBe(true);
    expect(scratch.lastProbeCount).toBe(0);
    expect(countSame).toBe(count);

    // Wrap-safety across s = 0 / C
    const sBefore = ring.circumferenceM - 20;
    const nBefore = packSandDevilsInto(ring, sBefore, 0, dryBasin, scratch);
    expect(nBefore).toBeGreaterThan(15);
    for (let i = 0; i < nBefore; i++) {
      const relS = scratch.instances[i * SAND_DEVILS_INSTANCE_FLOATS] ?? 0;
      expect(Math.abs(relS)).toBeLessThanOrEqual(1080.5);
    }

    // O'Neill Option B (bands = 6): window strip -> 0 instances, land strip -> active
    const cyl = bandedCylinderRing();
    const C = cyl.circumferenceM;
    const landCenterS = C / 12;
    const windowCenterS = (3 * C) / 12;
    expect(isSandInOneillWindow(cyl, landCenterS)).toBe(false);
    expect(isSandInOneillWindow(cyl, windowCenterS)).toBe(true);
    expect(packSandDevilsInto(cyl, windowCenterS, 0, dryBasin, scratch)).toBe(0);
    expect(packSandDevilsInto(cyl, landCenterS, 0, dryBasin, scratch)).toBeGreaterThan(10);
  });

  it('coalesces into sharedColorPass with HiFi-TAA internal viewport and meets CPU pack budget', async () => {
    const ring = debugRing();
    const mock = makeMockDevice();
    const pass = new SandDevilsPass();
    const dryBasin = () => 75;
    pass.setHeightSampler(dryBasin);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.6, 0.2, 0.75] });
    await pass.init(mock.device, ring);

    const view = emptyViewState();
    view.s = 2000;
    view.u = 0;
    view.h = 92;

    const ctx: HifiFrameContext = {
      device: mock.device,
      encoder: mock.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 2000, u: 0, h: 0 },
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
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(15);
    expect(mock.calls).not.toContain('beginRenderPass');
    expect(mock.getViewports()).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(mock.getScissors()).toEqual([[0, 0, 640, 360]]);

    // Second frame hits per-cell cache
    mock.reset();
    pass.encode(ctx);
    expect(pass.stats.lastCacheHit).toBe(true);
    expect(pass.stats.lastBindGroupRebuilds).toBe(1);

    // Coalesced path also accepts hasReadOnlyDepth: true
    mock.reset();
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.6, 0.2, 0.75] });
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

    // Nighttime (daylight < 0.30) -> 0 draws
    mock.reset();
    pass.setDebugOverride({ sunVisible: 0, sunDirLocal: [0.6, 0.2, -0.3] });
    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('night');

    // Rule-9 CPU pack budget on warm frame (< 0.25 ms real / 2.5 ms CI 10x)
    const scratch = createSandDevilsScratch();
    packSandDevilsInto(ring, 2000, 0, dryBasin, scratch);
    const bench = await measureBudget(() => {
      packSandDevilsInto(ring, 2002, 0, dryBasin, scratch);
    });
    console.log(
      `[sand-devils] CPU warm pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(2.5);

    pass.destroy();
  });

  it('skips GPU writes without standalone targets, falls back on async pipeline failure, and preserves Early-Z shader invariants', async () => {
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
    const pass = new SandDevilsPass();
    pass.setHeightSampler(() => 75);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.6, 0.2, 0.75] });
    await pass.init(asyncFailDevice, ring);
    expect(syncCreated).toBe(1);

    const view = emptyViewState();
    view.s = 2000;
    view.u = 0;
    view.h = 92;

    const baseCtx: HifiFrameContext = {
      device: asyncFailDevice,
      encoder: { beginRenderPass: undefined } as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 2000, u: 0, h: 0 },
      ring,
      timeS: 12,
      quality: 'high',
      width: 1920,
      height: 1080,
    };

    pass.encode(baseCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-basins');
    expect(writeSpy).not.toHaveBeenCalled();

    pass.encode({
      ...baseCtx,
      sharedColorPass: { encoder: mock.passEnc, hasDepth: true, hasReadOnlyDepth: false },
    } as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(writeSpy).toHaveBeenCalled();

    const f16Wgsl = buildSandDevilsShaderWgsl(true);
    expect(f16Wgsl).not.toContain('discard;');
    expect(SAND_DEVILS_SHADER_WGSL).not.toContain('discard;');
    expect(f16Wgsl).toContain('sdWrap2Pi');
    expect(f16Wgsl).toContain('@interpolate(flat, either) phases');
    pass.destroy();
  });

  it('hardens wrapSandDevilsAbsS at ts0=1e305, trimmed wrecked & numeric seed, Metal-3 HDR cap, f16->f32 fallback, and 0-byte steady-state upload dedup', async () => {
    const ring = debugRing();
    const circ = ring.circumferenceM;

    const hugeWrapped = wrapSandDevilsAbsS({ ts0: 1e305, s: 88.25 }, circ);
    expect(Number.isFinite(hugeWrapped)).toBe(true);
    expect(hugeWrapped).toBeGreaterThanOrEqual(0);
    expect(hugeWrapped).toBeLessThan(circ);
    expect(Object.is(wrapSandDevilsAbsS({ ts0: 0, s: -0 }, circ), 0)).toBe(true);

    expect(sandDevilsSkipReason({ ...ring, condition: '  WRecked ' as never }, 0.9, true)).toBe(
      'wrecked',
    );
    expect(sandDevilsSkipReason({ ...ring, wrecked: true } as RingSpec, 0.9, true)).toBe('wrecked');
    expect(isSandInOneillWindow(ring, Number.NaN)).toBe(false);

    const scratch = createSandDevilsScratch();
    expect(
      packSandDevilsInto(
        { ...ring, seed: 98765 as unknown as bigint },
        hugeWrapped,
        0,
        () => 75,
        scratch,
      ),
    ).toBeGreaterThan(10);

    // Static Metal-3 WGSL safety: offscreen cull, safeSandUnit, clampSandHdr, zero bare normalize/self-equality.
    expect(SAND_DEVILS_SHADER_F16_WGSL).toBe(buildSandDevilsShaderWgsl(true));
    for (const src of [SAND_DEVILS_SHADER_WGSL, SAND_DEVILS_SHADER_F16_WGSL]) {
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).toContain('fn safeSandUnit');
      expect(src).toContain('fn clampSandHdr');
      expect(src).toContain('cap / max(peak, 1e-6)');
      expect(src).not.toMatch(/\bnormalize\s*\(/);
      expect(src).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
    }

    // shader-f16 -> f32 compile fallback & 0-byte steady-state reducedMotion upload dedup.
    const compiledCodes: string[] = [];
    let attempt = 0;
    const writeBuffer = vi.fn();
    const mock = makeMockDevice();
    const fallbackDevice = {
      ...mock.device,
      createShaderModule: ({ code }: { code: string }) => {
        compiledCodes.push(code);
        return {} as GPUShaderModule;
      },
      createRenderPipelineAsync: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('simulated-f16-compile-error');
        return {} as GPURenderPipeline;
      },
      createRenderPipeline: () => {
        if (attempt === 1) throw new Error('simulated-f16-sync-error');
        return {} as GPURenderPipeline;
      },
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = new SandDevilsPass();
    pass.setHeightSampler(() => 75);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.6, 0.2, 0.75] });
    await pass.init(fallbackDevice, ring);
    expect(pass.stats.usedF16).toBe(false);
    expect(compiledCodes.length).toBe(2);
    expect(compiledCodes[0]).toContain('enable f16;');
    expect(compiledCodes[1]).not.toContain('enable f16;');

    const view = emptyViewState();
    view.ts0 = 1e305;
    view.s = 2000;
    view.u = 0;
    view.h = 92;
    const frameUniforms = {} as GPUBuffer;
    pass.setReducedMotion(true);
    pass.encode({
      device: fallbackDevice,
      frameUniforms,
      view,
      origin: { absS: 2000, u: 0, h: 0 },
      ring,
      timeS: 10,
      quality: 'high',
      width: 1920,
      height: 1080,
      sharedColorPass: { encoder: mock.passEnc, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    expect(writeBuffer).toHaveBeenCalledTimes(2);

    writeBuffer.mockClear();
    pass.encode({
      device: fallbackDevice,
      frameUniforms,
      view,
      origin: { absS: 2000, u: 0, h: 0 },
      ring,
      timeS: 999,
      quality: 'high',
      width: 1920,
      height: 1080,
      sharedColorPass: { encoder: mock.passEnc, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(0);

    // Non-arid biomes & orbital altitude (h = 4000 m) fast-skip with 0 writes/draws before probing.
    for (const gen of ['glacial-icecap-v1', 'coral-atoll-v1', 'cloud-forest-v1']) {
      expect(sandDevilsSkipReason({ ...ring, generator: gen }, 0.9, true)).toBe('no-basins');
    }
    expect(sandDevilsSkipReason(ring, 0.9, true, 4_000)).toBe('no-basins');
    expect(packSandDevilsInto(ring, 2000, 0, () => 75, createSandDevilsScratch(), 4_000)).toBe(0);
    // Mid-air 3D sphere culling (`d^2 > 1080^2`) omits distant ground vortices cleanly.
    const camJustAbove = computeSandBasinCeilingM(ring) + 1120;
    expect(sandDevilsSkipReason(ring, 0.9, true, camJustAbove)).toBe('none');
    expect(
      packSandDevilsInto(ring, 2000, 0, () => 40, createSandDevilsScratch(), camJustAbove),
    ).toBe(0);

    writeBuffer.mockClear();
    pass.encode({
      device: fallbackDevice,
      frameUniforms,
      view: { ...view, ts0: 0, h: 4_000 },
      origin: { absS: 0, u: 0, h: 0 },
      ring: { ...ring, generator: 'glacial-icecap-v1' },
      timeS: 10,
      quality: 'high',
      width: 1920,
      height: 1080,
      sharedColorPass: { encoder: mock.passEnc, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-basins');
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(0);

    pass.destroy();
  });
});
