// Unit tests for Sunlit Turquoise Reef & Atoll Gliding Sea Turtles
// (`?flags=lagoon-turtles`, order 326 = PASS_ORDER.clouds + 16).
import { emptyViewState, type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import createLagoonTurtlesPass, {
  buildLagoonTurtlesShaderWgsl,
  flag,
  LAGOON_TURTLES_SHADER_F16_WGSL,
  LAGOON_TURTLES_SHADER_WGSL,
  LagoonTurtlesPass,
} from './pass.ts';
import {
  createLagoonTurtlesScratch,
  isLagoonTurtlesInOneillWindow,
  LAGOON_TURTLES_CAPS,
  LAGOON_TURTLES_FLAG,
  LAGOON_TURTLES_FROZEN_TIME_S,
  LAGOON_TURTLES_INSTANCE_FLOATS,
  LAGOON_TURTLES_MAX_AGL_M,
  LAGOON_TURTLES_MAX_DEPTH_M,
  LAGOON_TURTLES_MAX_STROKE_HZ,
  LAGOON_TURTLES_MIN_DEPTH_M,
  LAGOON_TURTLES_MIN_STROKE_HZ,
  LAGOON_TURTLES_PASS_ORDER,
  type LagoonTurtlesHeightSampler,
  lagoonTurtlesOneillBandPairCount,
  lagoonTurtlesStaticSkipReason,
  packLagoonTurtlesInto,
  wrapLagoonTurtlesAbsS,
} from './placement.ts';

interface FakeGpuTracker {
  device: GPUDevice;
  writeBufferCalls: { buffer: GPUBuffer; byteLength: number; data: Float32Array }[];
  sharedDraws: { vertexCount: number; instanceCount: number }[];
  standaloneDraws: { vertexCount: number; instanceCount: number; depthReadOnly: boolean }[];
  standaloneEnds: number;
  destroyedBuffers: number;
  createPipelineGate?: () => Promise<void>;
}

function createFakeGpu(opts: { hasF16?: boolean; deferPipeline?: boolean } = {}): {
  tracker: FakeGpuTracker;
  releasePipeline: () => void;
} {
  let releasePipeline = () => {};
  const pipelinePromise = opts.deferPipeline
    ? new Promise<void>((resolve) => {
        releasePipeline = resolve;
      })
    : Promise.resolve();

  const tracker: FakeGpuTracker = {
    device: null as unknown as GPUDevice,
    writeBufferCalls: [],
    sharedDraws: [],
    standaloneDraws: [],
    standaloneEnds: 0,
    destroyedBuffers: 0,
  };

  const features = new Set<string>(opts.hasF16 ? ['shader-f16'] : []);
  const device = {
    features,
    createShaderModule: ({ label, code }: { label?: string; code: string }) => ({ label, code }),
    createBindGroupLayout: ({ label }: { label?: string }) => ({ label }),
    createPipelineLayout: ({ label }: { label?: string }) => ({ label }),
    createRenderPipelineAsync: async ({ label }: { label?: string }) => {
      await pipelinePromise;
      return { label } as unknown as GPURenderPipeline;
    },
    createBuffer: ({ label, size }: { label?: string; size: number }) =>
      ({
        label,
        size,
        destroy() {
          tracker.destroyedBuffers++;
        },
      }) as unknown as GPUBuffer,
    createBindGroup: ({ label }: { label?: string }) => ({ label }) as unknown as GPUBindGroup,
    queue: {
      writeBuffer(
        buffer: GPUBuffer,
        _offset: number,
        data: ArrayBufferLike,
        dataOffset = 0,
        byteLength = data.byteLength - dataOffset,
      ) {
        const copy = new Float32Array(data.slice(dataOffset, dataOffset + byteLength));
        tracker.writeBufferCalls.push({ buffer, byteLength, data: copy });
      },
    },
  } as unknown as GPUDevice;

  tracker.device = device;
  return { tracker, releasePipeline };
}

function makeFrameCtx(
  tracker: FakeGpuTracker,
  opts: {
    ring?: RingSpec;
    sM?: number;
    uM?: number;
    hM?: number;
    timeS?: number;
    width?: number;
    height?: number;
    quality?: 'low' | 'high';
    shared?: boolean;
    hasDepth?: boolean;
    frameUniforms?: GPUBuffer;
  } = {},
): FrameContext {
  const ring = opts.ring ?? debugRing();
  const sM = opts.sM ?? 1200;
  const uM = opts.uM ?? 0;
  const hM = opts.hM ?? 14;
  const view = {
    ...emptyViewState(),
    ts0: 0,
    s: sM,
    u: uM,
    h: hM,
    timeS: opts.timeS ?? 6.5,
  };

  const sharedEnc = {
    setViewport() {},
    setScissorRect() {},
    setPipeline() {},
    setBindGroup() {},
    draw(vertexCount: number, instanceCount = 1) {
      tracker.sharedDraws.push({ vertexCount, instanceCount });
    },
  } as unknown as GPURenderPassEncoder;

  const encoder = {
    beginRenderPass(desc: GPURenderPassDescriptor) {
      const depthReadOnly = Boolean(desc.depthStencilAttachment?.depthReadOnly);
      return {
        setViewport() {},
        setScissorRect() {},
        setPipeline() {},
        setBindGroup() {},
        draw(vertexCount: number, instanceCount = 1) {
          tracker.standaloneDraws.push({ vertexCount, instanceCount, depthReadOnly });
        },
        end() {
          tracker.standaloneEnds++;
        },
      } as unknown as GPURenderPassEncoder;
    },
  } as unknown as GPUCommandEncoder;

  const ctx: HifiFrameContext = {
    device: tracker.device,
    encoder,
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: opts.frameUniforms ?? ({ label: 'fu-1' } as unknown as GPUBuffer),
    ring,
    view,
    origin: { absS: sM, u: uM, h: hM },
    timeS: opts.timeS ?? 6.5,
    dtS: 1 / 60,
    width: opts.width ?? 1280,
    height: opts.height ?? 720,
    quality: opts.quality ?? 'high',
    sharedColorPass: opts.shared
      ? {
          encoder: sharedEnc,
          hasDepth: opts.hasDepth ?? true,
        }
      : undefined,
  };
  return ctx;
}

/** Clear turquoise shallow reef floor (`h = -6.0 m`, strictly inside `-12.0..-1.2 m`). */
const SHALLOW_REEF_SAMPLER: LagoonTurtlesHeightSampler = () => -6.0;

/** Deep pelagic abyss (`h = -40 m`, outside `-12.0..-1.2 m`). */
const DEEP_ABYSS_SAMPLER: LagoonTurtlesHeightSampler = () => -40.0;

/** Dry upland (`h = +12 m`, zero shallows). */
const DRY_LAND_SAMPLER: LagoonTurtlesHeightSampler = () => 12.0;

describe('LagoonTurtlesPass (?flags=lagoon-turtles, order 326)', () => {
  it('auto-discovers behind ?flags=lagoon-turtles at unused order 326 (PASS_ORDER.clouds + 16)', () => {
    expect(flag).toBe(LAGOON_TURTLES_FLAG);
    expect(LAGOON_TURTLES_PASS_ORDER).toBe(PASS_ORDER.clouds + 16);
    expect(LAGOON_TURTLES_PASS_ORDER).toBe(326);
    expect(LAGOON_TURTLES_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);

    const discovered = [{ id: 'lagoon-turtles', module: localPassModule }] satisfies PassEntry[];
    const entry = discovered.find((d) => d.id === 'lagoon-turtles');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(LAGOON_TURTLES_FLAG);
    expect(entry?.module.default).toBe(createLagoonTurtlesPass);

    const off = enabledPasses(discovered, new Set());
    expect(off.some((p) => p.id === 'lagoon-turtles')).toBe(false);

    const on = enabledPasses(discovered, new Set([LAGOON_TURTLES_FLAG]));
    const inst = on.find((p) => p.id === 'lagoon-turtles');
    expect(inst).toBeDefined();
    expect(inst?.module.default().order).toBe(326);
  });

  it('composes algebraic f32 and shader-f16 WGSL cleanly with zero pow/derivatives and zenith NaN guard', () => {
    const f32Code = buildLagoonTurtlesShaderWgsl(false);
    const f16Code = buildLagoonTurtlesShaderWgsl(true);

    expect(f32Code).toBe(LAGOON_TURTLES_SHADER_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');

    for (const code of [f32Code, f16Code]) {
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).toContain('dot(rawRight, rawRight) >= 1e-6');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      expect(code).not.toMatch(/\bmeta\b/);
    }
  });

  it('places deterministic gliding turtles (0.5-4.0 m deep, 0.24-0.44 Hz), caches high-altitude AGL & excludes O’Neill -8 m glass', () => {
    const atollRing: RingSpec = {
      ...debugRing(),
      generator: 'coral-atoll-v1',
    };
    const scratchA = createLagoonTurtlesScratch();
    const scratchB = createLagoonTurtlesScratch();

    let probes = 0;
    const countingReef: LagoonTurtlesHeightSampler = (r, s, u) => {
      probes++;
      return SHALLOW_REEF_SAMPLER(r, s, u);
    };

    const first = packLagoonTurtlesInto(
      atollRing,
      1200,
      0,
      14,
      'high',
      true,
      scratchA,
      countingReef,
    );
    expect(first.skipReason).toBe('none');
    expect(first.cacheHit).toBe(false);
    expect(first.visibleCount).toBeGreaterThan(20);
    expect(first.visibleCount).toBeLessThanOrEqual(LAGOON_TURTLES_CAPS.high);
    expect(probes).toBeGreaterThan(0);

    // Every sea turtle glides strictly 0.5..4.0 m below sea level with calm 0.24..0.44 Hz strokes.
    for (let i = 0; i < first.visibleCount; i++) {
      const subH = scratchA.packed[i * LAGOON_TURTLES_INSTANCE_FLOATS + 2] ?? 0;
      const strokeHz = scratchA.packed[i * LAGOON_TURTLES_INSTANCE_FLOATS + 6] ?? 0;
      expect(subH).toBeLessThanOrEqual(-LAGOON_TURTLES_MIN_DEPTH_M);
      expect(subH).toBeGreaterThanOrEqual(-LAGOON_TURTLES_MAX_DEPTH_M);
      expect(strokeHz).toBeGreaterThanOrEqual(LAGOON_TURTLES_MIN_STROKE_HZ - 1e-4);
      expect(strokeHz).toBeLessThanOrEqual(LAGOON_TURTLES_MAX_STROKE_HZ + 1e-4);
    }

    // Warm frame performs 0 height probes and preserves bit-identical output.
    const probesBeforeWarm = probes;
    const warm = packLagoonTurtlesInto(
      atollRing,
      1200,
      0,
      14,
      'high',
      true,
      scratchA,
      countingReef,
    );
    expect(warm.cacheHit).toBe(true);
    expect(warm.visibleCount).toBe(first.visibleCount);
    expect(probes).toBe(probesBeforeWarm);

    // Determinism across fresh scratch buffers.
    const second = packLagoonTurtlesInto(
      atollRing,
      1200,
      0,
      14,
      'high',
      true,
      scratchB,
      SHALLOW_REEF_SAMPLER,
    );
    expect(second.visibleCount).toBe(first.visibleCount);
    expect(
      Array.from(scratchA.packed.subarray(0, first.visibleCount * LAGOON_TURTLES_INSTANCE_FLOATS)),
    ).toEqual(
      Array.from(scratchB.packed.subarray(0, second.visibleCount * LAGOON_TURTLES_INSTANCE_FLOATS)),
    );

    // Low quality tier strictly caps visible instances at LAGOON_TURTLES_CAPS.low (32).
    const lowRes = packLagoonTurtlesInto(
      atollRing,
      1200,
      0,
      14,
      'low',
      true,
      scratchB,
      SHALLOW_REEF_SAMPLER,
    );
    expect(lowRes.visibleCount).toBeGreaterThan(0);
    expect(lowRes.visibleCount).toBeLessThanOrEqual(LAGOON_TURTLES_CAPS.low);

    // Deep abyss & dry land yield 0 sea turtles ('no-shallows').
    const abyss = packLagoonTurtlesInto(
      atollRing,
      1200,
      0,
      14,
      'high',
      true,
      createLagoonTurtlesScratch(),
      DEEP_ABYSS_SAMPLER,
    );
    expect(abyss.visibleCount).toBe(0);
    expect(abyss.skipReason).toBe('no-shallows');

    const dry = packLagoonTurtlesInto(
      atollRing,
      1200,
      0,
      20,
      'high',
      true,
      createLagoonTurtlesScratch(),
      DRY_LAND_SAMPLER,
    );
    expect(dry.visibleCount).toBe(0);
    expect(dry.skipReason).toBe('no-shallows');

    // Dedicated cacheCamGroundKey: steady high-altitude (AGL > 160 m) frames on a fresh scratch
    // OR after ring change execute exact 0 additional probes!
    const highScratch = createLagoonTurtlesScratch();
    let highProbes = 0;
    const countingHigh: LagoonTurtlesHeightSampler = (r, s, u) => {
      highProbes++;
      return SHALLOW_REEF_SAMPLER(r, s, u);
    };
    const high1 = packLagoonTurtlesInto(
      atollRing,
      1200,
      0,
      LAGOON_TURTLES_MAX_AGL_M + 20,
      'high',
      true,
      highScratch,
      countingHigh,
    );
    expect(high1.visibleCount).toBe(0);
    expect(high1.skipReason).toBe('high-altitude');
    expect(highProbes).toBe(1);

    const high2 = packLagoonTurtlesInto(
      atollRing,
      1200,
      0,
      LAGOON_TURTLES_MAX_AGL_M + 20,
      'high',
      true,
      highScratch,
      countingHigh,
    );
    expect(high2.visibleCount).toBe(0);
    expect(high2.skipReason).toBe('high-altitude');
    expect(highProbes).toBe(1);

    // Ring switch invalidates cacheCamGroundKey once, then returns to 0 probes on steady frames.
    const otherRing: RingSpec = { ...atollRing, seed: atollRing.seed + 99n };
    packLagoonTurtlesInto(
      otherRing,
      1200,
      0,
      LAGOON_TURTLES_MAX_AGL_M + 20,
      'high',
      true,
      highScratch,
      countingHigh,
    );
    expect(highProbes).toBe(2);
    packLagoonTurtlesInto(
      otherRing,
      1200,
      0,
      LAGOON_TURTLES_MAX_AGL_M + 20,
      'high',
      true,
      highScratch,
      countingHigh,
    );
    expect(highProbes).toBe(2);

    // O'Neill Option B cylinder (both even 6 and odd 3 bands) strictly excludes recessed -8 m glass
    // window strips at cell center, anchor AND ±(swimSpanM + shellLenM)!
    for (const bands of [6, 3]) {
      const circumferenceM = 20_480;
      const cylRing: RingSpec = {
        ...debugRing(),
        circumferenceM,
        radiusM: circumferenceM / (Math.PI * 2),
        widthM: 32_000,
        ends: 'caps',
        bands,
        generator: 'oneill-banded-v1',
      };
      // Band 0 is Land Strip [0, 1/6), Band 1 is Window Strip [1/6, 2/6).
      const landCenterS = circumferenceM / 12;
      const windowCenterS = (3 * circumferenceM) / 12;

      expect(isLagoonTurtlesInOneillWindow(cylRing, landCenterS)).toBe(false);
      expect(isLagoonTurtlesInOneillWindow(cylRing, windowCenterS)).toBe(true);

      let windowProbes = 0;
      const glassProbeSampler: LagoonTurtlesHeightSampler = () => {
        windowProbes++;
        return -8.0; // recessed -8 m Option B glass floor would fool a naive bathymetry check
      };
      const glassRes = packLagoonTurtlesInto(
        cylRing,
        windowCenterS,
        0,
        12,
        'high',
        true,
        createLagoonTurtlesScratch(),
        glassProbeSampler,
      );
      expect(glassRes.visibleCount).toBe(0);
      expect(glassRes.skipReason).toBe('no-shallows');
      // Only the 1 camera AGL probe runs; 0 cell bathymetry probes touch the glass strip!
      expect(windowProbes).toBe(1);

      const landScratch = createLagoonTurtlesScratch();
      const landRes = packLagoonTurtlesInto(
        cylRing,
        landCenterS,
        0,
        12,
        'high',
        true,
        landScratch,
        SHALLOW_REEF_SAMPLER,
      );
      expect(landRes.visibleCount).toBeGreaterThan(15);
      for (let i = 0; i < landRes.visibleCount; i++) {
        const ds = landScratch.packed[i * LAGOON_TURTLES_INSTANCE_FLOATS + 0] ?? 0;
        const shellLen = landScratch.packed[i * LAGOON_TURTLES_INSTANCE_FLOATS + 3] ?? 1.5;
        const swimSpan = landScratch.packed[i * LAGOON_TURTLES_INSTANCE_FLOATS + 5] ?? 8;
        const absS = landCenterS + ds;
        expect(isLagoonTurtlesInOneillWindow(cylRing, absS, swimSpan + shellLen)).toBe(false);
      }
    }
  });

  it('maintains wrap-safe continuity across the s = 0 / C circumferential seam', () => {
    const ring: RingSpec = {
      ...debugRing(),
      circumferenceM: 36_000,
      generator: 'coral-atoll-v1',
    };
    const scratchLeft = createLagoonTurtlesScratch();
    const scratchRight = createLagoonTurtlesScratch();

    const left = packLagoonTurtlesInto(
      ring,
      ring.circumferenceM - 2,
      0,
      12,
      'high',
      true,
      scratchLeft,
      SHALLOW_REEF_SAMPLER,
    );
    const right = packLagoonTurtlesInto(
      ring,
      2,
      0,
      12,
      'high',
      true,
      scratchRight,
      SHALLOW_REEF_SAMPLER,
    );
    expect(left.visibleCount).toBeGreaterThan(20);
    expect(right.visibleCount).toBeGreaterThan(20);

    // Every packed ds stays cleanly within ±maxRadiusM across the wrap boundary.
    for (let i = 0; i < left.visibleCount; i++) {
      const ds = scratchLeft.packed[i * LAGOON_TURTLES_INSTANCE_FLOATS + 0] ?? 0;
      expect(Math.abs(ds)).toBeLessThanOrEqual(260);
    }
    for (let i = 0; i < right.visibleCount; i++) {
      const ds = scratchRight.packed[i * LAGOON_TURTLES_INSTANCE_FLOATS + 0] ?? 0;
      expect(Math.abs(ds)).toBeLessThanOrEqual(260);
    }
  });

  it('enforces 0-draw skips (disabled, night, arid/polar/volcanic, wrecked, zero-viewport), coalescing, reducedMotion & stale initToken', async () => {
    const { tracker } = createFakeGpu({ hasF16: true });
    const pass = new LagoonTurtlesPass({ heightSampler: SHALLOW_REEF_SAMPLER });
    await pass.init(tracker.device);
    expect(pass.useF16).toBe(true);

    // 1. Disabled -> exact 0 draws / 0 writeBuffer
    pass.setEnabled(false);
    pass.encode(makeFrameCtx(tracker, { shared: true }));
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(tracker.writeBufferCalls.length).toBe(0);

    // 2. Excluded arid / polar / volcanic biomes -> exact 0 draws / 0 writeBuffer
    pass.setEnabled(true);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.3, 0.2, 0.92] });
    for (const gen of [
      'desert-dunes-v1',
      'salt-flats-v1',
      'mesa-buttes-v1',
      'volcanic-caldera-v1',
      'glacial-icecap-v1',
      'badlands-hoodoos-v1',
    ]) {
      pass.encode(
        makeFrameCtx(tracker, { ring: { ...debugRing(), generator: gen }, shared: true }),
      );
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(pass.stats.lastSkippedReason).toBe('excluded-biome');
    }
    expect(tracker.writeBufferCalls.length).toBe(0);

    // 3. Wrecked habitat -> exact 0 draws / 0 writeBuffer
    pass.encode(
      makeFrameCtx(tracker, {
        ring: { ...debugRing(), condition: 'wrecked' },
        shared: true,
      }),
    );
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('wrecked');

    // 4. Night / low sun (sunElevRad < 0.08) -> exact 0 draws / 0 writeBuffer
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.999, 0.0, 0.02] });
    pass.encode(makeFrameCtx(tracker, { shared: true }));
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('night');
    expect(tracker.writeBufferCalls.length).toBe(0);

    // 5. Zero viewport -> exact 0 draws
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.3, 0.2, 0.92] });
    pass.encode(makeFrameCtx(tracker, { width: 0, height: 0, shared: true }));
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('zero-viewport');

    // 6. Active sunlit coalesced draw -> 1 shared draw, 0 standalone passes
    const atoll = { ...debugRing(), generator: 'coral-atoll-v1' };
    pass.encode(makeFrameCtx(tracker, { ring: atoll, shared: true, timeS: 12.5 }));
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(tracker.sharedDraws.length).toBe(1);
    expect(tracker.standaloneDraws.length).toBe(0);
    expect(pass.stats.lastBindGroupRebuilds).toBe(1);

    // 7. reducedMotion locks params.anim.x to exact LAGOON_TURTLES_FROZEN_TIME_S and dedups 2nd steady frame to 0 B
    pass.setReducedMotion(true);
    tracker.writeBufferCalls.length = 0;
    pass.encode(makeFrameCtx(tracker, { ring: atoll, shared: true, timeS: 4.0 }));
    const frozenA = tracker.writeBufferCalls[0]?.data[0];
    expect(frozenA).toBeCloseTo(LAGOON_TURTLES_FROZEN_TIME_S, 4);
    expect(pass.stats.lastUploadedBytes).toBe(48);

    tracker.writeBufferCalls.length = 0;
    pass.encode(makeFrameCtx(tracker, { ring: atoll, shared: true, timeS: 29.0 }));
    expect(tracker.writeBufferCalls.length).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);

    // 8. Standalone fallback uses depthReadOnly: true and always calls end()
    pass.encode(makeFrameCtx(tracker, { ring: atoll, shared: false, timeS: 15.0 }));
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(tracker.standaloneDraws.length).toBe(1);
    expect(tracker.standaloneDraws[0]?.depthReadOnly).toBe(true);
    expect(tracker.standaloneEnds).toBe(1);

    // 9. destroy() cleans up buffers and skips subsequent encodes
    pass.destroy();
    expect(tracker.destroyedBuffers).toBe(2);
    pass.encode(makeFrameCtx(tracker, { ring: atoll, shared: true }));
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('inactive');

    // 10. Stale #initToken guard: destroy() during async init prevents zombie pipeline activation
    const deferred = createFakeGpu({ deferPipeline: true });
    const zombiePass = new LagoonTurtlesPass({ heightSampler: SHALLOW_REEF_SAMPLER });
    const initP = zombiePass.init(deferred.tracker.device);
    zombiePass.destroy();
    deferred.releasePipeline();
    await initP;
    zombiePass.encode(makeFrameCtx(deferred.tracker, { ring: atoll, shared: true }));
    expect(zombiePass.stats.lastDrawCalls).toBe(0);
    expect(zombiePass.stats.lastSkippedReason).toBe('inactive');
  });

  it('meets warm-frame CPU pack budget (< 0.15 ms/frame target, 10x CI guard)', async () => {
    const ring: RingSpec = {
      ...debugRing(),
      generator: 'coral-atoll-v1',
    };
    const scratch = createLagoonTurtlesScratch();
    // Prime cell & AGL caches
    packLagoonTurtlesInto(ring, 1200, 0, 14, 'high', true, scratch, SHALLOW_REEF_SAMPLER);

    // Real budget: < 0.15 ms/frame; CI guard at 10x (1.5 ms) per AGENTS.md rule 9.
    const budget = await measureBudget(() => {
      const res = packLagoonTurtlesInto(
        ring,
        1200.5,
        0.4,
        14,
        'high',
        true,
        scratch,
        SHALLOW_REEF_SAMPLER,
      );
      if (res.visibleCount <= 0) throw new Error('expected visible lagoon turtles');
    });

    console.log(
      `cpu.lagoon-turtles warm pack: ${budget.ms.toFixed(4)} ms raw (${budget.normalisedMs.toFixed(4)} ms norm, factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(budget.normalisedMs).toBeLessThan(1.5);
  });

  it('specializes ltvec3 for f16, preserves dot(rawRight, rawRight) >= 1e-6, reuses standalone descriptor, supports sync pipeline fallback, and coalesces with hasReadOnlyDepth', async () => {
    const f16Wgsl = buildLagoonTurtlesShaderWgsl(true);
    const f32Wgsl = LAGOON_TURTLES_SHADER_WGSL;
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias ltvec3 = vec3<f16>;');
    expect(f16Wgsl).not.toContain('discard;');
    expect(f16Wgsl).not.toMatch(/\bmeta\b/);
    expect(f16Wgsl).toContain('dot(rawRight, rawRight) >= 1e-6');
    expect(f32Wgsl).toContain('alias ltvec3 = vec3<f32>;');

    const { tracker } = createFakeGpu({ hasF16: true });
    const bglEntries: Array<{ binding: number; visibility: number }> = [];
    const syncDevice = {
      ...tracker.device,
      createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
        for (const e of desc.entries) {
          bglEntries.push({ binding: e.binding, visibility: e.visibility });
        }
        return { label: desc.label };
      },
      createRenderPipelineAsync: undefined,
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => ({ label: desc.label }),
    } as unknown as GPUDevice;

    const atoll: RingSpec = { ...debugRing(), generator: 'coral-atoll-v1' };
    const pass = new LagoonTurtlesPass({ heightSampler: SHALLOW_REEF_SAMPLER });
    await pass.init(syncDevice);
    expect(bglEntries).toEqual([
      { binding: 0, visibility: 0x1 },
      { binding: 1, visibility: 0x3 },
      { binding: 2, visibility: 0x1 },
    ]);

    const writesBefore = tracker.writeBufferCalls.length;
    const badCtx = makeFrameCtx(tracker, { ring: atoll, shared: false });
    badCtx.encoder = {} as unknown as GPUCommandEncoder;
    pass.encode(badCtx);
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(tracker.writeBufferCalls.length).toBe(writesBefore);

    const sharedEnc = {
      setViewport() {},
      setScissorRect() {},
      setPipeline() {},
      setBindGroup() {},
      draw(vertexCount: number, instanceCount = 1) {
        tracker.sharedDraws.push({ vertexCount, instanceCount });
      },
    } as unknown as GPURenderPassEncoder;
    const roCtx = makeFrameCtx(tracker, { ring: atoll, shared: false }) as HifiFrameContext;
    roCtx.colorView = undefined as unknown as GPUTextureView;
    roCtx.depthView = undefined as unknown as GPUTextureView;
    roCtx.sharedColorPass = { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: true };
    pass.encode(roCtx);
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);

    const seenDescs: GPURenderPassDescriptor[] = [];
    const standaloneCtx = makeFrameCtx(tracker, { ring: atoll, shared: false });
    standaloneCtx.encoder = {
      beginRenderPass(desc: GPURenderPassDescriptor) {
        seenDescs.push(desc);
        return {
          setViewport() {},
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        };
      },
    } as unknown as GPUCommandEncoder;
    pass.encode(standaloneCtx);
    pass.encode(standaloneCtx);
    expect(seenDescs.length).toBe(2);
    expect(seenDescs[0]).toBe(seenDescs[1]);
    const firstCol = Array.from(seenDescs[0]?.colorAttachments ?? [])[0];
    expect(firstCol?.view).toBeNull();
    expect(seenDescs[0]?.depthStencilAttachment?.view).toBeNull();

    pass.destroy();
  });

  it('hardens Metal 3 WGSL (zero bare normalize), overflow-safe wrapLagoonTurtlesAbsS, O’Neill band guards, f16 fallback & upload dedup', async () => {
    expect(LAGOON_TURTLES_SHADER_F16_WGSL).toBe(buildLagoonTurtlesShaderWgsl(true));
    for (const src of [LAGOON_TURTLES_SHADER_WGSL, LAGOON_TURTLES_SHADER_F16_WGSL]) {
      expect(src).toContain('clampLagoonTurtlesHdr');
      expect(src).toContain('ltSafeNorm3');
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).not.toContain('vec4<f32>(0.0, 0.0, 2.0, 1.0)');
      expect(src).not.toMatch(/\bnormalize\s*\(/);
      expect(src).not.toMatch(/\bmeta\b/);
    }

    const C = 20_480;
    const hugeTs0 = 5 * 2 ** 1018;
    const wrappedHuge = wrapLagoonTurtlesAbsS(hugeTs0, 99.5, C);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(C);
    expect(Object.is(wrapLagoonTurtlesAbsS(0, -0, C), 0)).toBe(true);

    const cylDefault: RingSpec = {
      ...debugRing(),
      ends: 'caps',
      generator: 'oneill-banded-v1',
      bands: undefined,
    };
    expect(lagoonTurtlesOneillBandPairCount(cylDefault)).toBe(3);
    expect(lagoonTurtlesOneillBandPairCount({ ...cylDefault, bands: 0 })).toBe(0);
    expect(lagoonTurtlesOneillBandPairCount({ ...cylDefault, ends: 'rim' })).toBe(0);

    const ring = debugRing();
    expect(
      lagoonTurtlesStaticSkipReason(
        { ...ring, condition: '  WRECKED  ' as unknown as RingSpec['condition'] },
        true,
      ),
    ).toBe('wrecked');
    expect(lagoonTurtlesStaticSkipReason({ ...ring, generator: '  DESERT-DUNES-V1  ' }, true)).toBe(
      'excluded-biome',
    );

    const { tracker } = createFakeGpu({ hasF16: true });
    let attempts = 0;
    const fallbackDevice = {
      ...tracker.device,
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        attempts++;
        if (attempts === 1) throw new Error('simulated f16 compile error');
        return { label: desc.label };
      },
    } as unknown as GPUDevice;

    const atoll: RingSpec = { ...ring, generator: 'coral-atoll-v1' };
    const pass = new LagoonTurtlesPass({ heightSampler: SHALLOW_REEF_SAMPLER });
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.3, 0.2, 0.92] });
    await pass.init(fallbackDevice);
    expect(attempts).toBe(2);
    expect(pass.useF16).toBe(false);
    expect(pass.usingF16).toBe(false);

    const ctx = makeFrameCtx(tracker, { ring: atoll, shared: true, timeS: -14.5 });
    ctx.view.ts0 = hugeTs0;
    pass.encode(ctx);
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(48);

    // Steady frame -> exact 0 uploaded bytes
    const writesBefore = tracker.writeBufferCalls.length;
    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(tracker.writeBufferCalls.length).toBe(writesBefore);

    pass.destroy();
  });
});
