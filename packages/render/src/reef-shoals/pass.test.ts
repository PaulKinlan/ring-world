// Node unit tests for `ReefShoalsPass` (`?flags=reef-shoals`, order 285):
// verifies auto-discovery, WGSL invariants (`shader-f16` + `f32`, zero pow/derivatives),
// fast-skips (`inactive`, `airless`, `wrecked`, `high-altitude > 350 m`), shallow-shelf
// `[-16 m, -1.2 m]` vs dry land & deep ocean exclusion, wrap-safety across `s = 0 / C`,
// O'Neill Option B window-strip exclusion, HiFi-TAA `640×360` coalesced viewport, warm-frame
// `0`-probe per-cell cache, and Rule-9 CPU pack budget.
import { emptyViewState, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createReefShoalsPass, {
  buildReefShoalsShaderWgsl,
  flag,
  partitionReefShoalsByKindInPlace,
  REEF_SHOALS_SHADER_WGSL,
  ReefShoalsPass,
} from './pass.ts';
import {
  computeReefDaylight,
  createReefShoalsScratch,
  isReefInOneillWindow,
  packReefShoalsInto,
  REEF_SHOALS_FLAG,
  REEF_SHOALS_INSTANCE_FLOATS,
  REEF_SHOALS_PASS_ORDER,
  reefShoalsSkipReason,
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

describe('ReefShoalsPass (Node)', () => {
  it('registers behind ?flags=reef-shoals at unused order 285 and validates WGSL invariants', () => {
    expect(flag).toBe(REEF_SHOALS_FLAG);
    expect(REEF_SHOALS_PASS_ORDER).toBe(PASS_ORDER.water + 5);
    expect(REEF_SHOALS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.water);
    expect(REEF_SHOALS_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);

    const pass = createReefShoalsPass() as ReefShoalsPass;
    expect(pass.name).toBe('reef-shoals');
    expect(pass.order).toBe(285);

    const f32Wgsl = REEF_SHOALS_SHADER_WGSL;
    const f16Wgsl = buildReefShoalsShaderWgsl(true);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f32Wgsl).toContain('cylinderCamRelPos(');
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
  });

  it('fast-skips airless, wrecked, high-altitude (>350 m), and inactive states with 0 draws', () => {
    const ring = debugRing();
    expect(reefShoalsSkipReason(ring, 20, false)).toBe('inactive');
    expect(reefShoalsSkipReason({ ...ring, condition: 'wrecked' }, 20, true)).toBe('wrecked');
    expect(
      reefShoalsSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        20,
        true,
      ),
    ).toBe('airless');
    expect(reefShoalsSkipReason(ring, 360, true)).toBe('high-altitude');
    expect(reefShoalsSkipReason(ring, -40, true)).toBe('high-altitude');
    expect(reefShoalsSkipReason(ring, 45, true)).toBe('none');
    expect(computeReefDaylight(0, -0.2)).toBe(0);
    expect(computeReefDaylight(1, 0.7)).toBe(1);
  });

  it('spawns both fish shoals and mantas strictly in shallow shelves [-16 m, -1.2 m], excluding dry land, deep ocean, and Option B windows', () => {
    const ring = debugRing();
    const scratch = createReefShoalsScratch();
    const shallowLagoon = () => -4.5;

    // Dry land (+5 m), wet beach (-0.4 m), deep ocean (-45 m) -> 0 instances
    expect(packReefShoalsInto(ring, 1000, 0, () => 5.0, scratch)).toBe(0);
    expect(packReefShoalsInto(ring, 1000, 0, () => -0.4, scratch)).toBe(0);
    expect(packReefShoalsInto(ring, 1000, 0, () => -45.0, scratch)).toBe(0);

    // Shallow turquoise lagoon (-4.5 m) -> both fish shoals (kind 0) and mantas (kind 1) strictly in [-2.5, -0.38] m
    const count = packReefShoalsInto(ring, 1000, 0, shallowLagoon, scratch);
    expect(count).toBeGreaterThan(20);
    let shoals = 0;
    let mantas = 0;
    for (let i = 0; i < count; i++) {
      const base = i * REEF_SHOALS_INSTANCE_FLOATS;
      const swimDepth = scratch.instances[base + 2] ?? 0;
      const kind = scratch.instances[base + 8] ?? 0;
      expect(swimDepth).toBeLessThanOrEqual(-0.38);
      expect(swimDepth).toBeGreaterThanOrEqual(-4.15);
      if (kind < 0.5) shoals++;
      else mantas++;
    }
    expect(shoals).toBeGreaterThan(5);
    expect(mantas).toBeGreaterThan(3);

    // Warm cache hit in same 36 m cell does 0 probes
    const countSame = packReefShoalsInto(ring, 1000, 0, shallowLagoon, scratch);
    expect(scratch.lastCacheHit).toBe(true);
    expect(scratch.lastProbeCount).toBe(0);
    expect(countSame).toBe(count);
    const countWarm = packReefShoalsInto(ring, 1002, 1, shallowLagoon, scratch);
    expect(scratch.lastCacheHit).toBe(true);
    expect(scratch.lastProbeCount).toBe(0);
    expect(countWarm).toBeGreaterThan(20);

    // Wrap-safety across s = 0 / C
    const sBefore = ring.circumferenceM - 10;
    const nBefore = packReefShoalsInto(ring, sBefore, 0, shallowLagoon, scratch);
    expect(nBefore).toBeGreaterThan(20);
    for (let i = 0; i < nBefore; i++) {
      const relS = scratch.instances[i * REEF_SHOALS_INSTANCE_FLOATS] ?? 0;
      expect(Math.abs(relS)).toBeLessThanOrEqual(216.5);
    }

    // O'Neill Option B (bands = 6): window strip -> 0 instances, land strip -> active
    const cyl = bandedCylinderRing();
    const C = cyl.circumferenceM;
    const landCenterS = C / 12;
    const windowCenterS = (3 * C) / 12;
    expect(isReefInOneillWindow(cyl, landCenterS)).toBe(false);
    expect(isReefInOneillWindow(cyl, windowCenterS)).toBe(true);
    expect(packReefShoalsInto(cyl, windowCenterS, 0, shallowLagoon, scratch)).toBe(0);
    expect(packReefShoalsInto(cyl, landCenterS, 0, shallowLagoon, scratch)).toBeGreaterThan(20);
  });

  it('coalesces into sharedColorPass with HiFi-TAA internal viewport and meets CPU pack budget', async () => {
    const ring = debugRing();
    const mock = makeMockDevice();
    const pass = new ReefShoalsPass();
    const shallowLagoon = () => -5.0;
    pass.setHeightSampler(shallowLagoon);
    pass.setDebugOverride({ sunVisible: 1, sunDirZ: 0.65 });
    await pass.init(mock.device, ring);

    const view = emptyViewState();
    view.s = 1200;
    view.u = 0;
    view.h = 28;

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
    expect(pass.stats.lastDrawCalls).toBe(2);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(mock.calls).not.toContain('beginRenderPass');
    expect(mock.getViewports()).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(mock.getScissors()).toEqual([[0, 0, 640, 360]]);

    // Standalone path also applies 640x360 internal viewport & guards missing frameUniforms/views.
    mock.reset();
    const standaloneCtx: HifiFrameContext = { ...ctx, sharedColorPass: undefined };
    pass.encode({ ...standaloneCtx, frameUniforms: undefined as unknown as GPUBuffer });
    expect(pass.stats.lastDrawCalls).toBe(0);
    pass.encode({ ...standaloneCtx, depthView: undefined as unknown as GPUTextureView });
    expect(pass.stats.lastDrawCalls).toBe(0);
    pass.encode(standaloneCtx);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.lastDrawCalls).toBe(2);
    expect(mock.getViewports()).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(mock.getScissors()).toEqual([[0, 0, 640, 360]]);

    // Verify specialized fsReefFish has zero per-pixel sin/cos calls & in-place kind partition works.
    const f32Wgsl = REEF_SHOALS_SHADER_WGSL;
    const evalFishStart = f32Wgsl.indexOf('fn evalReefFish(');
    const fsMantaStart = f32Wgsl.indexOf('fn fsReefManta(');
    expect(evalFishStart).toBeGreaterThan(0);
    expect(fsMantaStart).toBeGreaterThan(evalFishStart);
    const fishFragCode = f32Wgsl.slice(evalFishStart, fsMantaStart).replace(/\/\/.*$/gm, '');
    expect(fishFragCode).not.toMatch(/\b(sin|cos)\s*\(/);

    const stride = REEF_SHOALS_INSTANCE_FLOATS;
    const kindBuf = new Float32Array(5 * stride);
    const kinds = [1, 0, 1, 0, 0];
    for (let i = 0; i < kinds.length; i++) {
      kindBuf[i * stride] = i + 10;
      kindBuf[i * stride + 8] = kinds[i] ?? 0;
    }
    const fishCount = partitionReefShoalsByKindInPlace(kindBuf, 5);
    expect(fishCount).toBe(3);
    for (let i = 0; i < fishCount; i++) {
      expect(kindBuf[i * stride + 8]).toBeLessThan(0.5);
    }
    for (let i = fishCount; i < 5; i++) {
      expect(kindBuf[i * stride + 8]).toBeGreaterThanOrEqual(0.5);
    }

    // Second frame hits per-cell cache
    mock.reset();
    pass.encode(ctx);
    expect(pass.stats.lastCacheHit).toBe(true);
    expect(pass.stats.lastBindGroupRebuilds).toBe(1);

    // High-altitude fast-skip (> 350 m) -> 0 draws
    mock.reset();
    view.h = 400;
    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('high-altitude');

    // Rule-9 CPU pack budget on warm frame (< 0.25 ms real / 2.5 ms CI 10x)
    const scratch = createReefShoalsScratch();
    packReefShoalsInto(ring, 1200, 0, shallowLagoon, scratch);
    const bench = await measureBudget(() => {
      packReefShoalsInto(ring, 1200.5, 0, shallowLagoon, scratch);
    });
    console.log(
      `[reef-shoals] CPU warm pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(2.5);

    pass.destroy();
  });
});
