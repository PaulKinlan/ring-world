// Node unit tests for `BlossomDriftPass` (`?flags=blossom-drift`, order 319):
// verifies auto-discovery, WGSL invariants (`shader-f16` + `f32`, zero pow/derivatives),
// fast-skips (`inactive`, `airless`, `wrecked`, `high-altitude > 110 m AGL`), temperate woodland
// `[3 m, ceilingM]` vs ocean & alpine snowline exclusion, wrap-safety across `s = 0 / C`,
// O'Neill Option B window-strip exclusion, HiFi-TAA `640×360` coalesced viewport, warm-frame
// `0`-probe per-cell cache, and Rule-9 CPU pack budget.
import { emptyViewState, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createBlossomDriftPass, {
  BLOSSOM_DRIFT_HDR_CAP,
  BLOSSOM_DRIFT_SHADER_F16_WGSL,
  BLOSSOM_DRIFT_SHADER_WGSL,
  BlossomDriftPass,
  buildBlossomDriftShaderWgsl,
  deviceHasShaderF16,
  flag,
} from './pass.ts';
import {
  BLOSSOM_DRIFT_FLAG,
  BLOSSOM_DRIFT_INSTANCE_FLOATS,
  BLOSSOM_DRIFT_PASS_ORDER,
  blossomDriftOneillBandPairCount,
  blossomDriftSkipReason,
  computeBlossomCeilingM,
  computeBlossomDaylight,
  createBlossomDriftScratch,
  isBlossomInOneillWindow,
  isBlossomPosInOneillWindow,
  packBlossomDriftInto,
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

describe('BlossomDriftPass (Node)', () => {
  it('registers behind ?flags=blossom-drift at unused order 319 and validates WGSL invariants', () => {
    expect(flag).toBe(BLOSSOM_DRIFT_FLAG);
    expect(BLOSSOM_DRIFT_PASS_ORDER).toBe(PASS_ORDER.clouds + 9);
    expect(BLOSSOM_DRIFT_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);

    const pass = createBlossomDriftPass() as BlossomDriftPass;
    expect(pass.name).toBe('blossom-drift');
    expect(pass.order).toBe(319);

    const f32Wgsl = BLOSSOM_DRIFT_SHADER_WGSL;
    const f16Wgsl = buildBlossomDriftShaderWgsl(true);
    expect(f16Wgsl).toBe(BLOSSOM_DRIFT_SHADER_F16_WGSL);
    expect(BLOSSOM_DRIFT_HDR_CAP).toBe(0.85);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    for (const code of [f32Wgsl, f16Wgsl]) {
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).toContain('clampBlossomDriftHdr(');
      expect(code).not.toMatch(/\bdiscard\b/);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
    }
  });

  it('fast-skips inactive, airless, wrecked, and high-altitude (>110 m AGL) states with 0 draws', () => {
    const ring = debugRing();
    expect(blossomDriftSkipReason(ring, 6, false)).toBe('inactive');
    expect(blossomDriftSkipReason({ ...ring, condition: 'wrecked' }, 6, true)).toBe('wrecked');
    expect(
      blossomDriftSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        6,
        true,
      ),
    ).toBe('airless');
    expect(blossomDriftSkipReason(ring, 120, true)).toBe('high-altitude');
    expect(blossomDriftSkipReason(ring, -20, true)).toBe('high-altitude');
    expect(blossomDriftSkipReason(ring, 8, true)).toBe('none');
    expect(computeBlossomDaylight(0, -0.2)).toBe(0);
    expect(computeBlossomDaylight(1, 0.7)).toBe(1);
  });

  it('spawns petals & golden leaves strictly in wooded lowlands, excluding ocean, snow, and Option B windows', () => {
    const ring = debugRing();
    const scratch = createBlossomDriftScratch();
    const woodland = () => 45;
    const ceiling = computeBlossomCeilingM(ring);

    // Ocean (0 m), wet beach (1.5 m), and bare alpine snow (> ceiling) -> 0 instances
    expect(packBlossomDriftInto(ring, 1200, 0, () => 0, scratch)).toBe(0);
    expect(packBlossomDriftInto(ring, 1200, 0, () => 1.5, scratch)).toBe(0);
    expect(packBlossomDriftInto(ring, 1200, 0, () => ceiling + 40, scratch)).toBe(0);

    // Wooded lowland (45 m) -> both sakura petals (kind 0) and golden leaves (kind 1) in [1, 26] m AGL
    const count = packBlossomDriftInto(ring, 1200, 0, woodland, scratch);
    expect(count).toBeGreaterThan(40);
    let petals = 0;
    let leaves = 0;
    for (let i = 0; i < count; i++) {
      const base = i * BLOSSOM_DRIFT_INSTANCE_FLOATS;
      const agl = scratch.instances[base + 3] ?? 0;
      const kind = scratch.instances[base + 8] ?? 0;
      expect(agl).toBeGreaterThanOrEqual(1);
      expect(agl).toBeLessThanOrEqual(26);
      if (kind < 0.5) petals++;
      else leaves++;
    }
    expect(petals).toBeGreaterThan(15);
    expect(leaves).toBeGreaterThan(10);

    // Warm cache hit in same 18 m cell does 0 probes
    const countSame = packBlossomDriftInto(ring, 1200, 0, woodland, scratch);
    expect(scratch.lastCacheHit).toBe(true);
    expect(scratch.lastProbeCount).toBe(0);
    expect(countSame).toBe(count);

    // Wrap-safety across s = 0 / C
    const sBefore = ring.circumferenceM - 5;
    const nBefore = packBlossomDriftInto(ring, sBefore, 0, woodland, scratch);
    expect(nBefore).toBeGreaterThan(40);
    for (let i = 0; i < nBefore; i++) {
      const relS = scratch.instances[i * BLOSSOM_DRIFT_INSTANCE_FLOATS] ?? 0;
      expect(Math.abs(relS)).toBeLessThanOrEqual(90.5);
    }

    // O'Neill Option B (bands = 6): window strip -> 0 instances, land strip -> active
    const cyl = bandedCylinderRing();
    const C = cyl.circumferenceM;
    const landCenterS = C / 12;
    const windowCenterS = (3 * C) / 12;
    expect(isBlossomInOneillWindow(cyl, landCenterS)).toBe(false);
    expect(isBlossomInOneillWindow(cyl, windowCenterS)).toBe(true);
    expect(packBlossomDriftInto(cyl, windowCenterS, 0, woodland, scratch)).toBe(0);
    expect(packBlossomDriftInto(cyl, landCenterS, 0, woodland, scratch)).toBeGreaterThan(40);

    // Defaulted capped oneill-banded-v1 (omitted bands -> 3 pairs), Option A (bands=1 -> 0), open rim -> 0.
    const defaultBanded: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const optionACyl: RingSpec = { ...cyl, bands: 1, generator: 'oneill-habitat-v1' };
    const openRim: RingSpec = { ...cyl, ends: 'rim', bands: 6 };
    expect(blossomDriftOneillBandPairCount(defaultBanded)).toBe(3);
    expect(blossomDriftOneillBandPairCount(optionACyl)).toBe(0);
    expect(blossomDriftOneillBandPairCount(openRim)).toBe(0);

    const winTs0 = Math.floor(windowCenterS / TILE_BASE_M);
    const winLocalS = windowCenterS - winTs0 * TILE_BASE_M;
    expect(isBlossomInOneillWindow(defaultBanded, windowCenterS)).toBe(true);
    expect(isBlossomPosInOneillWindow(defaultBanded, { ts0: winTs0, s: winLocalS })).toBe(true);
    expect(isBlossomPosInOneillWindow(optionACyl, { ts0: winTs0, s: winLocalS })).toBe(false);
    expect(packBlossomDriftInto(defaultBanded, windowCenterS, 0, woodland, scratch)).toBe(0);
    expect(packBlossomDriftInto(optionACyl, windowCenterS, 0, woodland, scratch)).toBeGreaterThan(
      40,
    );
  });

  it('coalesces into sharedColorPass with HiFi-TAA internal viewport and meets CPU pack budget', async () => {
    const ring = debugRing();
    const mock = makeMockDevice();
    const pass = new BlossomDriftPass();
    const woodland = () => 45;
    pass.setHeightSampler(woodland);
    pass.setDebugOverride({ sunVisible: 1, sunDirZ: 0.65 });
    await pass.init(mock.device, ring);

    const view = emptyViewState();
    view.s = 1200;
    view.u = 0;
    view.h = 52;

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
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(40);
    expect(mock.calls).not.toContain('beginRenderPass');
    expect(mock.getViewports()).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(mock.getScissors()).toEqual([[0, 0, 640, 360]]);

    // Second frame hits per-cell cache and skips redundant uploads on reducedMotion steady state
    pass.setReducedMotion(true);
    mock.reset();
    pass.encode(ctx);
    expect(pass.stats.lastCacheHit).toBe(true);
    expect(pass.stats.lastBindGroupRebuilds).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);

    pass.encode({ ...ctx, timeS: 999.5 });
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(1);

    // Coalesces cleanly with hasReadOnlyDepth: true even without standalone colorView/depthView
    const roCtx: HifiFrameContext = {
      ...ctx,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      encoder: undefined as unknown as GPUCommandEncoder,
      sharedColorPass: {
        encoder: mock.passEnc,
        hasDepth: false,
        hasReadOnlyDepth: true,
      },
    };
    pass.encode(roCtx);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(deviceHasShaderF16(mock.device)).toBe(true);
    expect(pass.stats.lastUsedF16).toBe(true);

    // High-altitude fast-skip (> 110 m AGL) -> 0 draws
    mock.reset();
    view.h = 180;
    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('high-altitude');

    // Rule-9 CPU pack budget on warm frame (< 0.25 ms real / 2.5 ms CI 10x)
    const scratch = createBlossomDriftScratch();
    packBlossomDriftInto(ring, 1200, 0, woodland, scratch);
    const bench = await measureBudget(() => {
      packBlossomDriftInto(ring, 1200.5, 0, woodland, scratch);
    });
    console.log(
      `[blossom-drift] CPU warm pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(2.5);

    pass.destroy();
    expect(pass.stats.lastUsedF16).toBe(false);
    expect(pass.stats.lastUploadedBytes).toBe(0);
  });

  it('guards missing ctx/beginRenderPass before writeBuffer, applies 5-arg standalone viewport, and falls back to sync createRenderPipeline', async () => {
    const ring = debugRing();
    const writeBuffer = vi.fn();
    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const draw = vi.fn();
    const end = vi.fn();
    const device = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipeline: () => ({}) as GPURenderPipeline,
      createBuffer: () => ({ destroy: () => {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = new BlossomDriftPass();
    pass.setHeightSampler(() => 45);
    pass.setDebugOverride({ sunVisible: 1, sunDirZ: 0.65 });
    await pass.init(device, ring);

    const view = emptyViewState();
    view.s = 1200;
    view.h = 52;

    // Missing beginRenderPass on non-coalesced encoder skips before writeBuffer.
    pass.encode({
      device,
      encoder: {} as unknown as GPUCommandEncoder,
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
    });
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();

    // Standalone render pass receives 5-arg HiFi-TAA internal viewport and closes cleanly.
    const encoder = {
      beginRenderPass: () => ({
        setViewport,
        setScissorRect,
        setPipeline() {},
        setBindGroup() {},
        draw,
        end,
      }),
    } as unknown as GPUCommandEncoder;
    const standaloneCtx: HifiFrameContext = {
      device,
      encoder,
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
    };
    pass.encode(standaloneCtx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);

    pass.destroy();
  });
});
