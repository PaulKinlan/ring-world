// Node unit tests for `OceanSpoutsPass` (`?flags=ocean-spouts`, order 288):
// verifies auto-discovery, WGSL invariants (`shader-f16` + `f32`, zero pow/derivatives),
// fast-skips (`inactive`, `airless`, `wrecked`, `dry-world`, `high-altitude > 950 m`),
// deep-ocean `bedH <= -14.0 m` vs shallow reef & dry land exclusion, periodic 12-22 s surfacing
// cycle progression, wrap-safety across `s = 0 / C`, O'Neill Option B window-strip exclusion,
// HiFi-TAA `640×360` coalesced viewport, warm-frame `0`-probe per-cell cache, and Rule-9 CPU budget.
import { emptyViewState, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import createOceanSpoutsPass, {
  buildOceanSpoutsShaderWgsl,
  deviceHasShaderF16,
  flag,
  OCEAN_SPOUTS_HDR_CAP,
  OCEAN_SPOUTS_SHADER_F16_WGSL,
  OCEAN_SPOUTS_SHADER_WGSL,
  OceanSpoutsPass,
} from './pass.ts';
import {
  computeSpoutDaylight,
  createOceanSpoutsScratch,
  evaluatePodCyclePhase,
  isSpoutInOneillWindow,
  isSpoutPosInOneillWindow,
  OCEAN_SPOUTS_FLAG,
  OCEAN_SPOUTS_FROZEN_TIME_S,
  OCEAN_SPOUTS_INSTANCE_FLOATS,
  OCEAN_SPOUTS_PASS_ORDER,
  oceanSpoutsOneillBandPairCount,
  oceanSpoutsSkipReason,
  packOceanSpoutsInto,
  wrapOceanSpoutsAbsS,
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
    const f16Wgsl = OCEAN_SPOUTS_SHADER_F16_WGSL;
    expect(f16Wgsl).toBe(buildOceanSpoutsShaderWgsl(true));
    expect(OCEAN_SPOUTS_HDR_CAP).toBe(1.45);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('@location(3) animPhase: f32');
    expect(f16Wgsl).toContain('let phasePeriod = 31.41592653589793;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      const code = src.replace(/\/\/[^\n]*/g, '');
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).toContain('const OS_HDR_CAP: f32 = 1.45;');
      expect(code).toContain('fn clampOceanSpoutHdr(');
      expect(code).toContain('vec3<f32>(64.0)');
      expect(code).not.toContain('discard;');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(code).not.toMatch(/\bmeta\s*:/);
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

    // Defaulted O'Neill Option B (`ends: 'caps'`, `generator: 'oneill-banded-v1'`, omitted `bands`)
    // normalizes to 3 land+window pairs and invalidates cached Option A pods cleanly.
    const defaultedCyl: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const oddCyl: RingSpec = { ...cyl, bands: 3 };
    const optionACyl: RingSpec = { ...cyl, bands: 1, generator: 'oneill-banded-v1' };
    expect(oceanSpoutsOneillBandPairCount(cyl)).toBe(3);
    expect(oceanSpoutsOneillBandPairCount(oddCyl)).toBe(3);
    expect(oceanSpoutsOneillBandPairCount(defaultedCyl)).toBe(3);
    expect(oceanSpoutsOneillBandPairCount(optionACyl)).toBe(0);
    expect(oceanSpoutsOneillBandPairCount(ring)).toBe(0);
    expect(isSpoutInOneillWindow(defaultedCyl, windowCenterS)).toBe(true);
    expect(isSpoutInOneillWindow(defaultedCyl, landCenterS)).toBe(false);

    const winTile = Math.floor(windowCenterS / TILE_BASE_M);
    const winRem = windowCenterS - winTile * TILE_BASE_M;
    expect(isSpoutPosInOneillWindow(defaultedCyl, { ts0: winTile, s: winRem, u: 0, h: 0 })).toBe(
      true,
    );
    expect(isSpoutPosInOneillWindow(optionACyl, { ts0: winTile, s: winRem, u: 0, h: 0 })).toBe(
      false,
    );

    const cacheScratch = createOceanSpoutsScratch();
    expect(
      packOceanSpoutsInto(
        optionACyl,
        windowCenterS,
        0,
        OCEAN_SPOUTS_FROZEN_TIME_S,
        deepOcean,
        cacheScratch,
      ),
    ).toBeGreaterThanOrEqual(4);
    expect(
      packOceanSpoutsInto(
        defaultedCyl,
        windowCenterS,
        0,
        OCEAN_SPOUTS_FROZEN_TIME_S,
        deepOcean,
        cacheScratch,
      ),
    ).toBe(0);
    expect(cacheScratch.lastCacheHit).toBe(false);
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

  it('guards missing standalone targets before writeBuffer, coalesces read-only depth, falls back on async rejection, and resets f16 on destroy', async () => {
    const ring = debugRing();
    const mock = makeMockDevice();
    let syncCreated = 0;
    const f16Device = {
      ...mock.device,
      features: new Set<string>(['shader-f16']),
      createRenderPipeline: () => {
        syncCreated++;
        return {} as GPURenderPipeline;
      },
      createRenderPipelineAsync: async () => {
        throw new Error('async pipeline unavailable');
      },
    } as unknown as GPUDevice;
    const f32Device = { ...mock.device, features: new Set<string>() } as unknown as GPUDevice;

    expect(deviceHasShaderF16(f16Device)).toBe(true);
    expect(deviceHasShaderF16(f32Device)).toBe(false);
    expect(deviceHasShaderF16(null)).toBe(false);

    const writeSpy = vi.spyOn(f16Device.queue, 'writeBuffer');
    const pass = createOceanSpoutsPass({
      enabled: false,
      reducedMotion: true,
      heightSampler: () => -45.0,
    });
    expect(pass.enabled).toBe(false);
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    pass.setEnabled(true);
    pass.setReducedMotion(false);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.6, 0.2, 0.72] });
    await pass.init(f16Device, ring);
    expect(syncCreated).toBe(1);
    expect(pass.usingF16).toBe(true);

    const view = emptyViewState();
    view.s = 4000;
    view.u = 0;
    view.h = 42;

    const incompleteCtx: HifiFrameContext = {
      device: f16Device,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 4000, u: 0, h: 0 },
      ring,
      timeS: OCEAN_SPOUTS_FROZEN_TIME_S,
      quality: 'high',
      width: 1920,
      height: 1080,
    };

    // Missing standalone targets/beginRenderPass skips BEFORE any GPU writeBuffer!
    pass.encode(incompleteCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-deep-water');
    expect(writeSpy).not.toHaveBeenCalled();

    // Coalescing into read-only depth (`hasDepth: false, hasReadOnlyDepth: true`) succeeds without standalone views.
    pass.encode({
      ...incompleteCtx,
      sharedColorPass: { encoder: mock.passEnc, hasDepth: false, hasReadOnlyDepth: true },
    } as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.lastUsedF16).toBe(true);
    expect(writeSpy).toHaveBeenCalled();

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
  });

  it('hardens WGSL finiteness, overflow-safe wrapping, f16 fallback, and bit-exact steady-frame upload dedup', async () => {
    for (const src of [OCEAN_SPOUTS_SHADER_WGSL, OCEAN_SPOUTS_SHADER_F16_WGSL]) {
      const code = src.replace(/\/\/[^\n]*/g, '');
      expect(code).not.toMatch(/\bnormalize\s*\(/);
      expect(code).not.toMatch(/\b([A-Za-z_]\w*(?:\.[xyzwrgba]+)?)\s*==\s*\1\b/);
      expect(code).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(code).toContain('cap / max(peak, 1e-6)');
    }

    const hugeWrap = wrapOceanSpoutsAbsS({ ts0: 5 * 2 ** 1018, s: 123.5 }, 20_480);
    expect(Number.isFinite(hugeWrap)).toBe(true);
    expect(hugeWrap).toBeGreaterThanOrEqual(0);
    expect(hugeWrap).toBeLessThan(20_480);
    expect(Object.is(wrapOceanSpoutsAbsS({ ts0: 0, s: -0 }, 20_480), 0)).toBe(true);
    expect(oceanSpoutsSkipReason({ ...debugRing(), condition: ' WRECKED ' as 'wrecked' }, 40)).toBe(
      'wrecked',
    );

    const ring = debugRing();
    const mock = makeMockDevice();
    let f16Rejected = false;
    const fallbackDevice = {
      ...mock.device,
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        if (desc.code.includes('enable f16;')) {
          f16Rejected = true;
          throw new Error('f16 unsupported at compile time');
        }
        return {} as GPUShaderModule;
      },
    } as unknown as GPUDevice;
    const writeSpy = vi.spyOn(fallbackDevice.queue, 'writeBuffer');
    const pass = new OceanSpoutsPass({ heightSampler: () => -45.0 });
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.6, 0.2, 0.72] });
    await pass.init(fallbackDevice, ring);
    expect(f16Rejected).toBe(true);
    expect(pass.usingF16).toBe(false);

    const view = emptyViewState();
    view.s = 4000;
    view.u = 0;
    view.h = 42;
    const ctx: HifiFrameContext = {
      device: fallbackDevice,
      encoder: mock.encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 4000, u: 0, h: 0 },
      ring,
      timeS: OCEAN_SPOUTS_FROZEN_TIME_S,
      quality: 'high',
      width: 1280,
      height: 720,
    };

    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    const firstWrites = writeSpy.mock.calls.length;

    // Identical steady frame deduplicates BOTH params and instance uploads (0 bytes uploaded).
    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeSpy.mock.calls.length).toBe(firstWrites);
    pass.destroy();
  });
});
