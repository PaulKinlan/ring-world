// Node unit & contract tests for Sunlit Badlands & Desert Red-Rock Thermal Heat-Haze Shimmer
// (`?flags=canyon-shimmer`, unused order 327 = PASS_ORDER.clouds + 17).

import type { FrameContext, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  buildCanyonShimmerShaderWgsl,
  CANYON_SHIMMER_SHADER_F16_WGSL,
  CANYON_SHIMMER_SHADER_WGSL,
  CanyonShimmerPass,
  createCanyonShimmerPass,
  flag,
} from './pass.ts';
import {
  CANYON_SHIMMER_FLAG,
  CANYON_SHIMMER_MAX_HDR_CAP,
  CANYON_SHIMMER_MAX_HIGH,
  CANYON_SHIMMER_MAX_LOW,
  CANYON_SHIMMER_PASS_ORDER,
  CANYON_SHIMMER_UNIFORM_BYTES,
  type CanyonShimmerHeightSampler,
  type CanyonShimmerViewInput,
  classifyCanyonShimmerBiome,
  createCanyonShimmerScratch,
  isCanyonShimmerInOneillWindow,
  packCanyonShimmerInto,
  wrapCanyonShimmerAbsS,
} from './placement.ts';

function makeRing(generator: string, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    ...overrides,
    atmosphere: {
      ...base.atmosphere,
      ...(overrides.atmosphere ?? {}),
    },
    generator,
  } as unknown as RingSpec;
}

function makeOneillRing(bands: number, generator = 'badlands-hoodoos-v1'): RingSpec {
  return makeRing(generator, {
    ends: 'caps',
    bands,
    radiusM: 4_000,
    widthM: 32_000,
    circumferenceM: Math.round(2 * Math.PI * 4_000),
  });
}

function makeView(overrides: Partial<CanyonShimmerViewInput> = {}): CanyonShimmerViewInput {
  return {
    ts0: 0,
    s: 1_200,
    u: 0,
    h: 65,
    yaw: 0,
    pitch: -0.06,
    fovRad: 1.2,
    ...overrides,
  };
}

const badlandsSampler: CanyonShimmerHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const worldS = ts0 * 16_384 + sOffsetM;
  return 42 + 18 * Math.sin(worldS * 0.02) * Math.cos(uM * 0.02);
};

const floodedBasinSampler: CanyonShimmerHeightSampler = () => -10;

function createFakeGpu(opts: { failF16Compile?: boolean } = {}) {
  const writes: Array<{ size: number; data: Float32Array }> = [];
  const draws: Array<{ vertices: number; instances: number; coalesced: boolean }> = [];
  const viewports: Array<{ w: number; h: number }> = [];
  let destroyedBuffers = 0;

  const device = {
    features: { has: (feat: string) => feat === 'shader-f16' },
    createShaderModule: (desc: { code?: string }) => {
      if (opts.failF16Compile && desc.code?.includes('enable f16;')) {
        throw new Error('simulated f16 compile failure');
      }
      return {};
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createRenderPipeline: () => ({}),
    createBuffer: (desc: { size: number }) => ({
      size: desc.size,
      destroy: () => {
        destroyedBuffers++;
      },
    }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: (
        _buf: unknown,
        _offset: number,
        src: ArrayBuffer,
        byteOffset: number,
        size: number,
      ) => {
        writes.push({ size, data: new Float32Array(src.slice(byteOffset, byteOffset + size)) });
      },
    },
  } as unknown as GPUDevice;

  const makeCtx = (
    ring: RingSpec,
    view: CanyonShimmerViewInput,
    ctxOpts: {
      width?: number;
      height?: number;
      internalWidth?: number;
      internalHeight?: number;
      quality?: 'low' | 'high';
      shared?: 'none' | 'depth' | 'readonly-depth' | 'depthless';
      omitStandaloneTargets?: boolean;
      timeS?: number;
    } = {},
  ): FrameContext => {
    const sharedMode = ctxOpts.shared ?? 'none';
    const sharedEnc = {
      setViewport: (_x: number, _y: number, w: number, h: number) => {
        viewports.push({ w, h });
      },
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: (vertices: number, instances = 1) => {
        draws.push({ vertices, instances, coalesced: true });
      },
    } as unknown as GPURenderPassEncoder;

    const sharedColorPass =
      sharedMode === 'none'
        ? undefined
        : {
            encoder: sharedEnc,
            hasDepth: sharedMode === 'depth' || sharedMode === 'readonly-depth',
            hasReadOnlyDepth: sharedMode === 'readonly-depth',
          };

    return {
      ring,
      view: { ...view, timeS: ctxOpts.timeS ?? 12 },
      timeS: ctxOpts.timeS ?? 12,
      width: ctxOpts.width ?? 1280,
      height: ctxOpts.height ?? 720,
      quality: ctxOpts.quality ?? 'high',
      colorView: ctxOpts.omitStandaloneTargets ? undefined : ({} as GPUTextureView),
      depthView: ctxOpts.omitStandaloneTargets ? undefined : ({} as GPUTextureView),
      frameUniforms: {} as GPUBuffer,
      encoder: ctxOpts.omitStandaloneTargets
        ? undefined
        : ({
            beginRenderPass: () => ({
              setViewport: (_x: number, _y: number, w: number, h: number) => {
                viewports.push({ w, h });
              },
              setScissorRect: () => {},
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: (vertices: number, instances = 1) => {
                draws.push({ vertices, instances, coalesced: false });
              },
              end: () => {},
            }),
          } as unknown as GPUCommandEncoder),
      sharedColorPass,
      targets:
        ctxOpts.internalWidth !== undefined && ctxOpts.internalHeight !== undefined
          ? { internalWidth: ctxOpts.internalWidth, internalHeight: ctxOpts.internalHeight }
          : undefined,
    } as unknown as HifiFrameContext;
  };

  return {
    device,
    makeCtx,
    writes,
    draws,
    viewports,
    get destroyedBuffers() {
      return destroyedBuffers;
    },
  };
}

describe('canyon-shimmer pass & placement', () => {
  it('exports auto-discovery flag, unused order 327, and valid f32/f16 WGSL invariants', () => {
    expect(flag).toBe(CANYON_SHIMMER_FLAG);
    expect(flag).toBe('canyon-shimmer');
    expect(CANYON_SHIMMER_PASS_ORDER).toBe(327);
    expect(CANYON_SHIMMER_UNIFORM_BYTES).toBe(64);

    const pass = createCanyonShimmerPass();
    expect(pass).toBeInstanceOf(CanyonShimmerPass);
    expect(pass.name).toBe('canyon-shimmer');
    expect(pass.order).toBe(327);

    const f32 = CANYON_SHIMMER_SHADER_WGSL;
    const f16 = CANYON_SHIMMER_SHADER_F16_WGSL;
    expect(f16).toContain('enable f16;');
    expect(f32).not.toContain('enable f16;');
    expect(buildCanyonShimmerShaderWgsl(true)).toBe(f16);
    expect(f32).toContain('cylinderCamRelPos(');
    expect(f32).toContain('fn clampCanyonShimmerHdr(');
    expect(f32).not.toMatch(/\bpow\s*\(/);
    expect(f32).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
    expect(f32).not.toMatch(/\bdiscard\s*;/);
    expect(f32).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
  });

  it('classifies arid vs non-arid generators and strictly excludes O’Neill Option B glass window strips (even 6 & odd 3 bands)', () => {
    for (const gen of [
      'badlands-hoodoos-v1',
      'mesa-buttes-v1',
      'canyon-rift-v1',
      'desert-dunes-v1',
      'salt-flats-v1',
    ]) {
      expect(classifyCanyonShimmerBiome(makeRing(gen))).toBe('arid-rich');
    }
    for (const gen of [
      'glacial-icecap-v1',
      'glacial-lagoons-v1',
      'alpine-fjord-v1',
      'coral-atoll-v1',
      'cloud-forest-v1',
      'ring-v1',
    ]) {
      expect(classifyCanyonShimmerBiome(makeRing(gen))).toBe('non-arid');
    }

    expect(classifyCanyonShimmerBiome(makeRing(' Badlands-Hoodoos-V1 '))).toBe('arid-rich');
    const wrappedHuge = wrapCanyonShimmerAbsS(
      { ts0: 1e305, s: 123.5 },
      makeRing('badlands-hoodoos-v1').circumferenceM,
    );
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(makeRing('badlands-hoodoos-v1').circumferenceM);
    expect(
      Object.is(
        wrapCanyonShimmerAbsS({ ts0: 0, s: -0 }, makeRing('badlands-hoodoos-v1').circumferenceM),
        0,
      ),
    ).toBe(true);

    for (const bands of [6, 3]) {
      const cyl = makeOneillRing(bands);
      const circ = cyl.circumferenceM;
      expect(isCanyonShimmerInOneillWindow(cyl, circ * (1 / 12), 20)).toBe(false);
      expect(isCanyonShimmerInOneillWindow(cyl, circ * (3 / 12), 20)).toBe(true);
      expect(isCanyonShimmerInOneillWindow(cyl, circ * (0.5 / 3 - 0.002), 20)).toBe(true);
    }
  });

  it('enforces all strict 0-draw skip gates and dedicated 0-probe high-altitude AGL cache', async () => {
    const gpu = createFakeGpu();
    const badlandsRing = makeRing('badlands-hoodoos-v1');
    const pass = createCanyonShimmerPass({ heightSampler: badlandsSampler });
    await pass.init(gpu.device, badlandsRing);

    const view = makeView();

    // 1. Disabled
    pass.setActive(false);
    pass.setDebugOverride({ sunElevRad: 0.6 });
    pass.encode(gpu.makeCtx(badlandsRing, view));
    expect(pass.lastSkipReason).toBe('disabled');
    expect(pass.lastDrawCalls).toBe(0);
    pass.setActive(true);

    // 2. Non-arid generators
    for (const gen of ['glacial-icecap-v1', 'coral-atoll-v1', 'cloud-forest-v1', 'ring-v1']) {
      pass.encode(gpu.makeCtx(makeRing(gen), view));
      expect(pass.lastSkipReason).toBe('non-arid');
      expect(pass.lastDrawCalls).toBe(0);
    }

    // 3. Cool sun (< 0.22 rad)
    pass.setDebugOverride({ sunElevRad: 0.05 });
    pass.encode(gpu.makeCtx(badlandsRing, view));
    expect(pass.lastSkipReason).toBe('cool-sun');
    expect(pass.lastDrawCalls).toBe(0);

    // 4. Vacuum (density <= 0.02)
    pass.setDebugOverride({ sunElevRad: 0.6 });
    pass.encode(
      gpu.makeCtx(
        makeRing('badlands-hoodoos-v1', {
          atmosphere: { ...badlandsRing.atmosphere, density: 0.01 },
        }),
        view,
      ),
    );
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(pass.lastDrawCalls).toBe(0);

    // 5. Wrecked
    const wreckedRing = { ...badlandsRing, condition: 'wrecked' } as unknown as RingSpec;
    pass.encode(gpu.makeCtx(wreckedRing, view));
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    // 6. High altitude (> 260 m AGL) — 1st frame probes once; 2nd steady frame in same cell takes 0 probes!
    pass.encode(gpu.makeCtx(badlandsRing, makeView({ h: 420 })));
    expect(pass.lastSkipReason).toBe('high-altitude');
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastProbes).toBe(1);
    pass.encode(gpu.makeCtx(badlandsRing, makeView({ h: 430 })));
    expect(pass.lastSkipReason).toBe('high-altitude');
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastCacheHit).toBe(true);
    expect(pass.lastProbes).toBe(0);

    // 7. No dry ground (flooded basin < 2 m)
    pass.setHeightSampler(floodedBasinSampler);
    pass.encode(gpu.makeCtx(badlandsRing, makeView({ h: 25 })));
    expect(pass.lastSkipReason).toBe('no-ground');
    expect(pass.lastDrawCalls).toBe(0);
    pass.setHeightSampler(badlandsSampler);

    // 8. Zero viewport
    pass.encode(gpu.makeCtx(badlandsRing, view, { width: 0, height: 720 }));
    expect(pass.lastSkipReason).toBe('zero-viewport');
    expect(pass.lastDrawCalls).toBe(0);

    expect(gpu.writes.length).toBe(0);
    expect(gpu.draws.length).toBe(0);

    pass.destroy();
    expect(gpu.destroyedBuffers).toBe(2);
  });

  it('uses warm-frame 0-probe cache, caps high/low veil counts, freezes 0-byte under reducedMotion, and coalesces with HiFi-TAA dynres viewport', async () => {
    const gpu = createFakeGpu();
    const ring = makeRing('badlands-hoodoos-v1');
    const pass = createCanyonShimmerPass({
      reducedMotion: true,
      heightSampler: badlandsSampler,
    });
    await pass.init(gpu.device, ring);
    expect(pass.usingF16).toBe(true);

    const view = makeView();
    pass.setDebugOverride({ sunElevRad: 0.62 });

    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1920,
        height: 1080,
        internalWidth: 960,
        internalHeight: 540,
        quality: 'high',
        shared: 'readonly-depth',
        timeS: 10,
      }),
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastCacheHit).toBe(false);
    expect(pass.lastProbes).toBeGreaterThan(0);
    expect(pass.lastVeilCount).toBeGreaterThan(0);
    expect(pass.lastVeilCount).toBeLessThanOrEqual(CANYON_SHIMMER_MAX_HIGH);
    expect(gpu.viewports[0]).toEqual({ w: 960, h: 540 });

    // 2nd steady-state reducedMotion frame reuses warm cache AND uploads 0 GPU bytes (bit-exact dedup)!
    const writesAfterFirst = gpu.writes.length;
    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1920,
        height: 1080,
        internalWidth: 960,
        internalHeight: 540,
        quality: 'high',
        shared: 'readonly-depth',
        omitStandaloneTargets: true,
        timeS: 510,
      }),
    );
    expect(pass.lastCacheHit).toBe(true);
    expect(pass.lastProbes).toBe(0);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(gpu.writes.length).toBe(writesAfterFirst);

    const u0 = gpu.writes[0];
    expect(u0).toBeDefined();
    if (!u0) return;
    expect(u0.data[2]).toBe(0);
    expect(u0.data[3]).toBe(0);
    expect(u0.data[5]).toBeCloseTo(CANYON_SHIMMER_MAX_HDR_CAP, 5);

    // Missing standalone targets skips cleanly BEFORE writeBuffer.
    const writesBeforeMissing = gpu.writes.length;
    pass.setReducedMotion(false);
    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1280,
        height: 720,
        quality: 'low',
        shared: 'none',
        omitStandaloneTargets: true,
        timeS: 30,
      }),
    );
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastUploadedBytes).toBe(0);
    expect(gpu.writes.length).toBe(writesBeforeMissing);

    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1280,
        height: 720,
        quality: 'low',
        shared: 'depthless',
        timeS: 30,
      }),
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastVeilCount).toBeLessThanOrEqual(CANYON_SHIMMER_MAX_LOW);

    // shader-f16 -> f32 compile fallback degrades cleanly.
    const fallbackGpu = createFakeGpu({ failF16Compile: true });
    const fallbackPass = createCanyonShimmerPass({ heightSampler: badlandsSampler });
    await fallbackPass.init(fallbackGpu.device, ring);
    expect(fallbackPass.usingF16).toBe(false);
    fallbackPass.destroy();

    pass.destroy();
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('meets warm CPU veil packing budget (< 0.05 ms target, 0.5 ms Rule-9 10x cap)', async () => {
    const ring = makeRing('badlands-hoodoos-v1');
    const view = makeView();
    const scratch = createCanyonShimmerScratch();
    const override = { sunElevRad: 0.62 };

    packCanyonShimmerInto(
      ring,
      view,
      10,
      1920,
      1080,
      true,
      false,
      true,
      badlandsSampler,
      override,
      scratch,
      false,
    );

    const { normalisedMs } = await measureBudget(() => {
      for (let i = 0; i < 64; i++) {
        packCanyonShimmerInto(
          ring,
          view,
          10 + i * 0.016,
          1920,
          1080,
          true,
          false,
          true,
          badlandsSampler,
          override,
          scratch,
          false,
        );
      }
    });
    const perFrameMs = normalisedMs / 64;
    // Real budget: < 0.05 ms/frame; Rule-9 test cap: 10x = 0.50 ms/frame.
    console.info(
      `cpu.canyon-shimmer warm packCanyonShimmerInto = ${perFrameMs.toFixed(4)} ms/frame`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });
});
