// Node unit tests for `ReefShoalsPass` (`?flags=reef-shoals`, order 285):
// verifies auto-discovery, WGSL invariants (`shader-f16` + `f32`, zero pow/derivatives),
// fast-skips (`inactive`, `airless`, `wrecked`, `high-altitude > 350 m`), shallow-shelf
// `[-16 m, -1.2 m]` vs dry land & deep ocean exclusion, wrap-safety across `s = 0 / C`,
// O'Neill Option B window-strip exclusion, HiFi-TAA `640×360` coalesced viewport, warm-frame
// `0`-probe per-cell cache, and Rule-9 CPU pack budget.
import { emptyViewState, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import defaultCreateReefShoalsPass, {
  buildReefShoalsShaderWgsl,
  createReefShoalsPass,
  deviceHasShaderF16,
  flag,
  REEF_SHOALS_HDR_CAP,
  REEF_SHOALS_SHADER_F16_WGSL,
  REEF_SHOALS_SHADER_WGSL,
  ReefShoalsPass,
} from './pass.ts';
import {
  computeReefDaylight,
  createReefShoalsScratch,
  isReefInOneillWindow,
  isReefPosInOneillWindow,
  packReefShoalsInto,
  REEF_SHOALS_FLAG,
  REEF_SHOALS_INSTANCE_FLOATS,
  REEF_SHOALS_PASS_ORDER,
  reefShoalsOneillBandPairCount,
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

function defaultedOptionBRing(): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    seed: 0x4f4e45494c4dn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    generator: 'oneill-banded-v1',
  };
}

function stripWgslComments(wgsl: string): string {
  return wgsl.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function makeMockDevice(opts?: {
  hasF16?: boolean;
  rejectAsyncPipeline?: boolean;
  throwOnEnd?: boolean;
}) {
  const calls: string[] = [];
  let viewports: number[][] = [];
  let scissors: number[][] = [];
  let writeBufferCalls = 0;
  let lastPassDesc: GPURenderPassDescriptor | null = null;
  const makeBuffer = () => ({ destroy: () => calls.push('buf.destroy') }) as unknown as GPUBuffer;
  const passEnc = {
    setViewport: (...args: number[]) => viewports.push(args),
    setScissorRect: (...args: number[]) => scissors.push(args),
    setPipeline: () => calls.push('setPipeline'),
    setBindGroup: () => calls.push('setBindGroup'),
    draw: (v: number, i: number) => calls.push(`draw(${v},${i})`),
    end: () => {
      calls.push('end');
      if (opts?.throwOnEnd) throw new Error('simulated pass.end failure');
    },
  } as unknown as GPURenderPassEncoder;

  const hasF16 = opts?.hasF16 ?? true;
  const device = {
    features: new Set<string>(hasF16 ? ['shader-f16'] : []),
    createShaderModule: () => ({}) as GPUShaderModule,
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createRenderPipeline: () => {
      calls.push('createRenderPipeline');
      return {} as GPURenderPipeline;
    },
    createRenderPipelineAsync: async () => {
      if (opts?.rejectAsyncPipeline) {
        throw new Error('async pipeline rejected');
      }
      return {} as GPURenderPipeline;
    },
    createBuffer: makeBuffer,
    createBindGroup: () => ({}) as GPUBindGroup,
    queue: {
      writeBuffer: () => {
        writeBufferCalls++;
      },
    },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: (desc: GPURenderPassDescriptor) => {
      lastPassDesc = desc;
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
    getWriteBufferCalls: () => writeBufferCalls,
    getLastPassDesc: () => lastPassDesc,
    reset() {
      calls.length = 0;
      viewports = [];
      scissors = [];
      writeBufferCalls = 0;
      lastPassDesc = null;
    },
  };
}

describe('ReefShoalsPass (Node)', () => {
  it('registers behind ?flags=reef-shoals at unused order 285 and validates WGSL invariants', () => {
    expect(flag).toBe(REEF_SHOALS_FLAG);
    expect(REEF_SHOALS_PASS_ORDER).toBe(PASS_ORDER.water + 5);
    expect(REEF_SHOALS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.water);
    expect(REEF_SHOALS_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);

    const pass = createReefShoalsPass({ enabled: true, reducedMotion: false });
    expect(pass).toBeInstanceOf(ReefShoalsPass);
    expect(defaultCreateReefShoalsPass()).toBeInstanceOf(ReefShoalsPass);
    expect(pass.name).toBe('reef-shoals');
    expect(pass.order).toBe(285);
    expect(pass.enabled).toBe(true);
    expect(pass.reducedMotion).toBe(false);
    expect(pass.usingF16).toBe(false);
    expect(REEF_SHOALS_HDR_CAP).toBeCloseTo(1.35, 6);

    const f32Wgsl = REEF_SHOALS_SHADER_WGSL;
    const f16Wgsl = REEF_SHOALS_SHADER_F16_WGSL;
    expect(f16Wgsl).toBe(buildReefShoalsShaderWgsl(true));
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      const code = stripWgslComments(src);
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).toContain('RS_HDR_CAP');
      expect(code).toContain('clampReefShoalHdr(');
      expect(code).not.toMatch(/\bdiscard\s*;/);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(code).not.toContain('meta:');
      for (const m of code.matchAll(
        /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }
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

    // O'Neill Option B (explicit bands = 6 & odd bands = 3) + defaulted Option B (`oneill-banded-v1`):
    const cyl = bandedCylinderRing();
    const defB = defaultedOptionBRing();
    const optA: RingSpec = { ...defB, generator: 'ring-v1', bands: undefined };
    expect(reefShoalsOneillBandPairCount(ring)).toBe(0);
    expect(reefShoalsOneillBandPairCount(optA)).toBe(0);
    expect(reefShoalsOneillBandPairCount({ ...cyl, bands: 1 })).toBe(0);
    expect(reefShoalsOneillBandPairCount({ ...cyl, bands: 3 })).toBe(3);
    expect(reefShoalsOneillBandPairCount(cyl)).toBe(3);
    expect(reefShoalsOneillBandPairCount(defB)).toBe(3);

    const C = cyl.circumferenceM;
    const landCenterS = C / 12;
    const windowCenterS = (3 * C) / 12;
    expect(isReefInOneillWindow(cyl, landCenterS)).toBe(false);
    expect(isReefInOneillWindow(cyl, windowCenterS)).toBe(true);
    expect(isReefInOneillWindow(defB, landCenterS)).toBe(false);
    expect(isReefInOneillWindow(defB, windowCenterS)).toBe(true);
    expect(
      isReefPosInOneillWindow(defB, {
        ts0: 2,
        s: windowCenterS - 2 * TILE_BASE_M,
        u: 0,
        h: 0,
      }),
    ).toBe(true);
    expect(packReefShoalsInto(cyl, windowCenterS, 0, shallowLagoon, scratch)).toBe(0);
    expect(packReefShoalsInto(cyl, landCenterS, 0, shallowLagoon, scratch)).toBeGreaterThan(20);

    // Switching Option A -> defaulted Option B at identical (s, u) invalidates cache cleanly
    const sameSpotA = packReefShoalsInto(optA, windowCenterS, 0, shallowLagoon, scratch);
    expect(sameSpotA).toBeGreaterThan(20);
    const sameSpotB = packReefShoalsInto(defB, windowCenterS, 0, shallowLagoon, scratch);
    expect(scratch.lastCacheHit).toBe(false);
    expect(sameSpotB).toBe(0);
    expect(packReefShoalsInto(defB, landCenterS, 0, shallowLagoon, scratch)).toBeGreaterThan(20);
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
    expect(pass.usingF16).toBe(true);
    expect(pass.stats.lastUsedF16).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    expect(mock.calls).not.toContain('beginRenderPass');
    expect(mock.getViewports()).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(mock.getScissors()).toEqual([[0, 0, 640, 360]]);

    // Second frame hits per-cell cache and skips redundant instance upload when stationary
    mock.reset();
    pass.setReducedMotion(true);
    pass.encode(ctx);
    expect(pass.stats.lastCacheHit).toBe(true);
    expect(pass.stats.lastBindGroupRebuilds).toBe(1);
    // Third frame on reducedMotion with unchanged camera uploads exact 0 bytes
    mock.reset();
    pass.encode({ ...ctx, timeS: 99 });
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(mock.getWriteBufferCalls()).toBe(0);

    // High-altitude fast-skip (> 350 m) -> 0 draws
    mock.reset();
    view.h = 400;
    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastUsedF16).toBe(false);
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
    expect(pass.usingF16).toBe(false);
    expect(pass.stats.lastUsedF16).toBe(false);
  });

  it('hardens standalone viewport, rp.end() cleanup, zero-writeBuffer guards, read-only depth coalescing, and async fallback', async () => {
    const ring = debugRing();
    const shallowLagoon = () => -5.0;

    // 1. Async pipeline fallback + non-f16 device
    const fallbackMock = makeMockDevice({
      hasF16: false,
      rejectAsyncPipeline: true,
      throwOnEnd: true,
    });
    expect(deviceHasShaderF16(fallbackMock.device)).toBe(false);
    expect(deviceHasShaderF16(null)).toBe(false);
    const pass = createReefShoalsPass({ heightSampler: shallowLagoon });
    pass.setDebugOverride({ sunVisible: 1, sunDirZ: 0.65 });
    await pass.init(fallbackMock.device, ring);
    expect(fallbackMock.calls).toContain('createRenderPipeline');
    expect(pass.usingF16).toBe(false);

    const view = emptyViewState();
    view.s = 1200;
    view.u = 0;
    view.h = 28;

    // 2. Missing standalone views/encoder skips BEFORE any queue.writeBuffer
    fallbackMock.reset();
    pass.encode({
      device: fallbackMock.device,
      encoder: fallbackMock.encoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 1200, u: 0, h: 0 },
      ring,
      timeS: 5,
      quality: 'high',
      width: 1920,
      height: 1080,
    });
    expect(fallbackMock.getWriteBufferCalls()).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(0);

    // 3. Standalone path applies HiFi-TAA 640x360 viewport AND clears attachment views even if pass.end() throws
    fallbackMock.reset();
    expect(() =>
      pass.encode({
        device: fallbackMock.device,
        encoder: fallbackMock.encoder,
        colorView: { id: 'c' } as unknown as GPUTextureView,
        depthView: { id: 'd' } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view,
        origin: { absS: 1200, u: 0, h: 0 },
        ring,
        timeS: 5,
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
      } as HifiFrameContext),
    ).toThrow('simulated pass.end failure');
    expect(fallbackMock.getViewports()).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(fallbackMock.getScissors()).toEqual([[0, 0, 640, 360]]);
    const desc = fallbackMock.getLastPassDesc();
    const colorAtt = Array.isArray(desc?.colorAttachments) ? desc.colorAttachments[0] : undefined;
    expect(colorAtt?.view).toBeUndefined();
    expect(desc?.depthStencilAttachment?.view).toBeUndefined();

    // 4. Read-only depth sharedColorPass coalesces without standalone colorView/depthView
    fallbackMock.reset();
    pass.encode({
      device: fallbackMock.device,
      encoder: fallbackMock.encoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 1200, u: 0, h: 0 },
      ring,
      timeS: 6,
      quality: 'high',
      width: 1920,
      height: 1080,
      sharedColorPass: {
        encoder: fallbackMock.passEnc,
        hasDepth: false,
        hasReadOnlyDepth: true,
      },
    } as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(fallbackMock.calls).not.toContain('beginRenderPass');

    pass.destroy();
  });

  it('skips 0 draws on setSerenityGain(<= 0.005) and uploads distinct ring-native uniform tints per ring seed', async () => {
    const ringA: RingSpec = { ...debugRing(), seed: 101n };
    const ringB: RingSpec = {
      ...debugRing(),
      seed: 999991n,
      star: { ...debugRing().star, colorRGB: [1.18, 0.78, 0.56] },
    };
    const uniformWrites: Float32Array[] = [];
    const mock = makeMockDevice({ hasF16: true });
    (
      mock.device.queue as unknown as {
        writeBuffer: (buf: GPUBuffer, off: number, data: ArrayBufferView) => void;
      }
    ).writeBuffer = (_buf: GPUBuffer, _off: number, data: ArrayBufferView) => {
      if (data.byteLength === 96) {
        uniformWrites.push(
          new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
        );
      }
    };
    const pass = createReefShoalsPass({ heightSampler: () => -4.5 });
    pass.setDebugOverride({ sunVisible: 1, sunDirZ: 0.7 });
    await pass.init(mock.device, ringA);
    const view = { ...emptyViewState(), s: 1200, u: 0, h: 28 };
    const mkCtx = (ring: RingSpec) =>
      ({
        device: mock.device,
        encoder: mock.encoder,
        frameUniforms: {} as GPUBuffer,
        view,
        origin: { absS: 1200, u: 0, h: 0 },
        ring,
        timeS: 5,
        quality: 'high',
        width: 1280,
        height: 720,
        sharedColorPass: { encoder: mock.passEnc, hasDepth: true },
      }) as unknown as HifiFrameContext;

    pass.setSerenityGain(0, 0);
    pass.encode(mkCtx(ringA));
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(uniformWrites.length).toBe(0);

    pass.setSerenityGain(0.005, 1);
    pass.encode(mkCtx(ringA));
    expect(pass.stats.lastDrawCalls).toBe(0);

    pass.setSerenityGain(1, 1);
    pass.encode(mkCtx(ringA));
    expect(pass.stats.lastDrawCalls).toBe(1);

    pass.setRing(ringB);
    pass.encode(mkCtx(ringB));
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(uniformWrites.length).toBeGreaterThanOrEqual(2);
    const first = uniformWrites[0];
    const last = uniformWrites[uniformWrites.length - 1];
    expect(first).toBeDefined();
    expect(last).toBeDefined();
    const diff = Boolean(
      first &&
        last &&
        first.slice(8, 20).some((v, idx) => Math.abs(v - (last[8 + idx] ?? v)) > 1e-4),
    );
    expect(diff).toBe(true);
    pass.destroy();
  });
});
