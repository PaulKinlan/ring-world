// Node unit tests for `OceanSpoutsPass` (`?flags=ocean-spouts`, order 288):
// verifies auto-discovery, WGSL invariants (`shader-f16` + `f32`, zero pow/derivatives),
// fast-skips (`inactive`, `airless`, `wrecked`, `dry-world`, `high-altitude > 950 m`),
// deep-ocean `bedH <= -14.0 m` vs shallow reef & dry land exclusion, periodic 12-22 s surfacing
// cycle progression, wrap-safety across `s = 0 / C`, O'Neill Option B window-strip exclusion,
// HiFi-TAA `640×360` coalesced viewport, warm-frame `0`-probe per-cell cache, and Rule-9 CPU budget.
import { emptyViewState, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createOceanSpoutsPass, {
  buildOceanSpoutsShaderWgsl,
  flag,
  OCEAN_SPOUTS_SHADER_WGSL,
  OceanSpoutsPass,
} from './pass.ts';
import {
  computeSpoutDaylight,
  createOceanSpoutsScratch,
  evaluatePodCyclePhase,
  isSpoutInOneillWindow,
  OCEAN_SPOUTS_FLAG,
  OCEAN_SPOUTS_FROZEN_TIME_S,
  OCEAN_SPOUTS_INSTANCE_FLOATS,
  OCEAN_SPOUTS_PASS_ORDER,
  oceanSpoutsSkipReason,
  packOceanSpoutsInto,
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

describe('OceanSpoutsPass (Node)', () => {
  it('registers behind ?flags=ocean-spouts at unused order 288 and validates WGSL invariants', () => {
    expect(flag).toBe(OCEAN_SPOUTS_FLAG);
    expect(OCEAN_SPOUTS_PASS_ORDER).toBe(PASS_ORDER.water + 8);
    expect(OCEAN_SPOUTS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.water);
    expect(OCEAN_SPOUTS_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);

    const pass = createOceanSpoutsPass() as OceanSpoutsPass;
    expect(pass.name).toBe('ocean-spouts');
    expect(pass.order).toBe(288);

    const f32Wgsl = OCEAN_SPOUTS_SHADER_WGSL;
    const f16Wgsl = buildOceanSpoutsShaderWgsl(true);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('@location(3) animPhase: f32');
    expect(f16Wgsl).toContain('let phasePeriod = 31.41592653589793;');
    expect(f32Wgsl).toContain('cylinderCamRelPos(');
    expect(f32Wgsl).not.toContain('discard;');
    expect(f16Wgsl).not.toContain('discard;');
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
  });

  it('maintains smooth phase progression at high session timeS = 43_200 without f16 quantization freeze', async () => {
    const ring = debugRing();
    const mock = makeMockDevice();
    const writes: Float32Array[] = [];
    (
      mock.device.queue as unknown as {
        writeBuffer: (buf: GPUBuffer, off: number, data: Float32Array) => void;
      }
    ).writeBuffer = (_buf, _off, data) => {
      if (data.length === 12) writes.push(new Float32Array(data));
    };
    const pass = new OceanSpoutsPass();
    pass.setHeightSampler(() => -45.0);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.6, 0.2, 0.72] });
    await pass.init(mock.device, ring);

    const view = emptyViewState();
    view.s = 4000;
    view.u = 0;
    view.h = 42;

    const encodeAt = (timeS: number) =>
      pass.encode({
        device: mock.device,
        encoder: mock.encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view,
        origin: { absS: 4000, u: 0, h: 0 },
        ring,
        timeS,
        quality: 'high',
        width: 1280,
        height: 720,
      });

    encodeAt(43_200);
    encodeAt(43_200 + 1 / 60);
    expect(writes.length).toBeGreaterThanOrEqual(2);
    const t0 = writes[0]?.[0] ?? 0;
    const t1 = writes[1]?.[0] ?? 0;
    expect(Number.isFinite(t0)).toBe(true);
    expect(Number.isFinite(t1)).toBe(true);
    expect(t0).toBeGreaterThanOrEqual(0);
    expect(t0).toBeLessThan(3000);
    expect(Math.abs(t1 - t0)).toBeGreaterThan(0.01);
    pass.destroy();
  });

  it('fast-skips inactive, airless, wrecked, dry-world, and high-altitude (>950 m) states with 0 draws', () => {
    const ring = debugRing();
    expect(oceanSpoutsSkipReason(ring, 40, false)).toBe('inactive');
    expect(oceanSpoutsSkipReason({ ...ring, condition: 'wrecked' }, 40, true)).toBe('wrecked');
    expect(
      oceanSpoutsSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        40,
        true,
      ),
    ).toBe('airless');
    expect(oceanSpoutsSkipReason({ ...ring, oceanFraction: 0 }, 40, true)).toBe('dry-world');
    expect(oceanSpoutsSkipReason(ring, 980, true)).toBe('high-altitude');
    expect(oceanSpoutsSkipReason(ring, -40, true)).toBe('high-altitude');
    expect(oceanSpoutsSkipReason(ring, 40, true)).toBe('none');
    expect(computeSpoutDaylight(0, -0.2)).toBe(0);
    expect(computeSpoutDaylight(1, 0.7)).toBe(1);

    // Surfacing cycle helper returns [0, 1) during active breath window and -1 when submerged.
    expect(evaluatePodCyclePhase(2, 16, 0.5, 0)).toBeCloseTo(0.25, 5);
    expect(evaluatePodCyclePhase(12, 16, 0.5, 0)).toBe(-1);
  });

  it('spawns staggered surfacing pods strictly in deep water (<= -14 m), excluding dry land, shallow reefs, and Option B windows', () => {
    const ring = debugRing();
    const scratch = createOceanSpoutsScratch();
    const deepOcean = () => -45.0;

    // Dry land (+10 m) and shallow reef (-5 m) -> 0 instances
    expect(packOceanSpoutsInto(ring, 4000, 0, OCEAN_SPOUTS_FROZEN_TIME_S, () => 10, scratch)).toBe(
      0,
    );
    expect(packOceanSpoutsInto(ring, 4000, 0, OCEAN_SPOUTS_FROZEN_TIME_S, () => -5, scratch)).toBe(
      0,
    );

    // Deep ocean (-45 m) -> paired instances (splash ring + upright spout/fluke) per active pod
    const count = packOceanSpoutsInto(
      ring,
      4000,
      0,
      OCEAN_SPOUTS_FROZEN_TIME_S,
      deepOcean,
      scratch,
    );
    expect(count).toBeGreaterThanOrEqual(8);
    expect(count % 2).toBe(0);
    expect(scratch.lastActivePods).toBe(count / 2);
    for (let i = 0; i < count; i += 2) {
      const b0 = i * OCEAN_SPOUTS_INSTANCE_FLOATS;
      const b1 = (i + 1) * OCEAN_SPOUTS_INSTANCE_FLOATS;
      expect(scratch.instances[b0 + 8]).toBe(1); // splash ring
      expect(scratch.instances[b1 + 8]).toBe(0); // upright spout + fluke
      const spoutH = scratch.instances[b1 + 2] ?? 0;
      expect(spoutH).toBeGreaterThanOrEqual(8);
      expect(spoutH).toBeLessThanOrEqual(18);
    }

    // Warm cache hit in same 384 m cell does 0 probes
    const countSame = packOceanSpoutsInto(
      ring,
      4000,
      0,
      OCEAN_SPOUTS_FROZEN_TIME_S,
      deepOcean,
      scratch,
    );
    expect(scratch.lastCacheHit).toBe(true);
    expect(scratch.lastProbeCount).toBe(0);
    expect(countSame).toBe(count);

    // Wrap-safety across s = 0 / C
    const sBefore = ring.circumferenceM - 25;
    const nBefore = packOceanSpoutsInto(
      ring,
      sBefore,
      0,
      OCEAN_SPOUTS_FROZEN_TIME_S,
      deepOcean,
      scratch,
    );
    expect(nBefore).toBeGreaterThanOrEqual(8);
    for (let i = 0; i < nBefore; i++) {
      const relS = scratch.instances[i * OCEAN_SPOUTS_INSTANCE_FLOATS] ?? 0;
      expect(Math.abs(relS)).toBeLessThanOrEqual(1920.5);
    }

    // O'Neill Option B (bands = 6): window strip -> 0 instances, land strip -> active
    const cyl = bandedCylinderRing();
    const C = cyl.circumferenceM;
    const landCenterS = C / 12;
    const windowCenterS = (3 * C) / 12;
    expect(isSpoutInOneillWindow(cyl, landCenterS)).toBe(false);
    expect(isSpoutInOneillWindow(cyl, windowCenterS)).toBe(true);
    expect(
      packOceanSpoutsInto(cyl, windowCenterS, 0, OCEAN_SPOUTS_FROZEN_TIME_S, deepOcean, scratch),
    ).toBe(0);
    expect(
      packOceanSpoutsInto(cyl, landCenterS, 0, OCEAN_SPOUTS_FROZEN_TIME_S, deepOcean, scratch),
    ).toBeGreaterThanOrEqual(4);
  });

  it('coalesces into sharedColorPass with HiFi-TAA internal viewport and meets CPU pack budget', async () => {
    const ring = debugRing();
    const mock = makeMockDevice();
    const pass = new OceanSpoutsPass();
    const deepOcean = () => -45.0;
    pass.setHeightSampler(deepOcean);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.6, 0.2, 0.72] });
    await pass.init(mock.device, ring);

    const view = emptyViewState();
    view.s = 4000;
    view.u = 0;
    view.h = 42;

    const ctx: HifiFrameContext = {
      device: mock.device,
      encoder: mock.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 4000, u: 0, h: 0 },
      ring,
      timeS: OCEAN_SPOUTS_FROZEN_TIME_S,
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
    expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(8);
    expect(mock.calls).not.toContain('beginRenderPass');
    expect(mock.getViewports()).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(mock.getScissors()).toEqual([[0, 0, 640, 360]]);

    // Second frame hits per-cell cache
    mock.reset();
    pass.encode(ctx);
    expect(pass.stats.lastCacheHit).toBe(true);
    expect(pass.stats.lastBindGroupRebuilds).toBe(1);

    // High-altitude fast-skip (> 950 m) -> 0 draws
    mock.reset();
    view.h = 1100;
    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('high-altitude');

    // Rule-9 CPU pack budget on warm frame (< 0.25 ms real / 2.5 ms CI 10x)
    const scratch = createOceanSpoutsScratch();
    packOceanSpoutsInto(ring, 4000, 0, OCEAN_SPOUTS_FROZEN_TIME_S, deepOcean, scratch);
    const bench = await measureBudget(() => {
      packOceanSpoutsInto(ring, 4002, 0, OCEAN_SPOUTS_FROZEN_TIME_S + 0.5, deepOcean, scratch);
    });
    console.log(
      `[ocean-spouts] CPU warm pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(2.5);

    // Standalone fallback also applies 640x360 viewport and clears attachment views even if end() throws.
    mock.reset();
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const standalonePass = new OceanSpoutsPass();
    standalonePass.setHeightSampler(deepOcean);
    standalonePass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.6, 0.2, 0.72] });
    await standalonePass.init(mock.device, ring);
    const throwingEncoder = {
      beginRenderPass(desc: GPURenderPassDescriptor) {
        capturedDesc = desc;
        return {
          ...mock.passEnc,
          end() {
            throw new Error('simulated-end');
          },
        } as unknown as GPURenderPassEncoder;
      },
    } as unknown as GPUCommandEncoder;
    const viewStandalone = emptyViewState();
    viewStandalone.s = 4000;
    viewStandalone.h = 42;
    const standaloneCtx: HifiFrameContext = {
      ...ctx,
      view: viewStandalone,
      sharedColorPass: undefined,
      encoder: throwingEncoder,
    };
    expect(() => standalonePass.encode(standaloneCtx)).toThrow('simulated-end');
    expect(mock.getViewports()).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(mock.getScissors()).toEqual([[0, 0, 640, 360]]);
    const descAfter = capturedDesc as GPURenderPassDescriptor | undefined;
    const colAtt = (descAfter?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0];
    expect(colAtt?.view).toBeUndefined();
    expect(descAfter?.depthStencilAttachment?.view).toBeUndefined();
    standalonePass.destroy();

    pass.destroy();
  });
});
