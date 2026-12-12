import { emptyViewState, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext, SharedColorPass } from '../frame/hifi-hooks.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import defaultFactory, {
  BRASH_ICE_PASS_ORDER,
  BRASH_ICE_SHADER_F16_WGSL,
  BRASH_ICE_SHADER_WGSL,
  BrashIcePass,
  buildBrashIceShaderWgsl,
  createBrashIcePass,
  flag,
} from './pass.ts';
import {
  BRASH_ICE_CELL_SIZE_M,
  BRASH_ICE_FLAG,
  BRASH_ICE_INSTANCE_FLOATS,
  BRASH_ICE_LOW_INSTANCES,
  BRASH_ICE_MAX_AGL_M,
  BRASH_ICE_MAX_INSTANCES,
  BRASH_ICE_VERTS_PER_INSTANCE,
  BrashIceCellCache,
  type BrashIceHeightSampler,
  brashIceBiomeMode,
  brashIceSkipReason,
  isBrashIceCoolStar,
  isBrashIceInOneillWindow,
  packBrashIceInto,
  wrapBrashIceAbsS,
  wrapDeltaS,
} from './placement.ts';

function makeGlacialLagoonRing(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    ...debugRing(),
    seed: 506329n,
    generator: 'glacial-lagoons-v1',
    ...overrides,
  };
}

function makeMockGpu(supportsF16 = false) {
  let writeBufferCount = 0;
  let drawCount = 0;
  let lastDrawVerts = 0;
  let lastDrawInstances = 0;
  let lastViewport: number[] | null = null;
  let beginRenderPassCount = 0;
  let lastRenderPassDesc: GPURenderPassDescriptor | null = null;
  let destroyedBuffers = 0;

  const makePassEncoder = () =>
    ({
      setViewport(x: number, y: number, w: number, h: number, minD: number, maxD: number) {
        lastViewport = [x, y, w, h, minD, maxD];
      },
      setScissorRect() {},
      setPipeline() {},
      setBindGroup() {},
      draw(verts: number, instances = 1) {
        drawCount += 1;
        lastDrawVerts = verts;
        lastDrawInstances = instances;
      },
      end() {},
    }) as unknown as GPURenderPassEncoder;

  const device = {
    features: {
      has: (feat: string) => supportsF16 && feat === 'shader-f16',
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: () => ({
      destroy() {
        destroyedBuffers += 1;
      },
    }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer() {
        writeBufferCount += 1;
      },
    },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass(desc: GPURenderPassDescriptor) {
      beginRenderPassCount += 1;
      lastRenderPassDesc = desc;
      return makePassEncoder();
    },
  } as unknown as GPUCommandEncoder;

  return {
    device,
    encoder,
    makePassEncoder,
    get counts() {
      return {
        writeBufferCount,
        drawCount,
        lastDrawVerts,
        lastDrawInstances,
        lastViewport,
        beginRenderPassCount,
        lastRenderPassDesc,
        destroyedBuffers,
      };
    },
    resetCounts() {
      writeBufferCount = 0;
      drawCount = 0;
      lastDrawVerts = 0;
      lastDrawInstances = 0;
      lastViewport = null;
      beginRenderPassCount = 0;
      lastRenderPassDesc = null;
    },
  };
}

function makeFrameCtx(
  encoder: GPUCommandEncoder,
  ring: RingSpec,
  overrides: Partial<HifiFrameContext> & {
    viewOverrides?: Partial<ViewState>;
    shared?: SharedColorPass;
  } = {},
): HifiFrameContext {
  const view: ViewState = {
    ...emptyViewState(),
    s: 1200,
    u: 0,
    h: 55,
    yaw: 0.15,
    pitch: -0.32,
    timeS: 100,
    ...overrides.viewOverrides,
  };
  return {
    encoder,
    ring,
    view,
    width: 1280,
    height: 720,
    timeS: 12.5,
    dtS: 1 / 60,
    quality: 'high',
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: {} as GPUBuffer,
    sharedColorPass: overrides.shared,
    ...overrides,
  } as HifiFrameContext;
}

describe('BrashIcePass (?flags=brash-ice)', () => {
  it('exposes exact metadata, auto-discovery factory, and verified-free PASS_ORDER.clouds + 19 (329)', () => {
    expect(flag).toBe(BRASH_ICE_FLAG);
    expect(BRASH_ICE_FLAG).toBe('brash-ice');
    expect(BRASH_ICE_PASS_ORDER).toBe(PASS_ORDER.clouds + 19);
    expect(BRASH_ICE_PASS_ORDER).toBe(329);

    const p = defaultFactory();
    expect(p).toBeInstanceOf(BrashIcePass);
    expect(p.name).toBe('brash-ice');
    expect(p.order).toBe(329);
  });

  it('produces safe f32 and f16 WGSL without pow(), derivatives, or inverted smoothsteps', () => {
    const f32Wgsl = buildBrashIceShaderWgsl(false);
    const f16Wgsl = buildBrashIceShaderWgsl(true);

    expect(f32Wgsl).toBe(BRASH_ICE_SHADER_WGSL);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      expect(src).toContain('cylinderCamRelPos');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      for (const m of src.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }
    }
  });

  it('enforces generator/star gating, depth band (-35..-1 m), warm 0-probe floe + dedicated 0-probe AGL cache, 360-deg concentric symmetry, wrap-safe seam, and O’Neill Option B -8 m glass exclusion (even 6 & odd 3 bands)', () => {
    const base = makeGlacialLagoonRing();

    for (const gen of ['glacial-lagoons-v1', 'glacial-icecap-v1', 'alpine-fjord-v1']) {
      expect(brashIceBiomeMode({ ...base, generator: gen })).toBe('glacial-rich');
    }
    const coolRedStar = { ...base.star, starClass: 'red', luminositySun: 0.25 };
    for (const gen of [
      'desert-dunes-v1',
      'coral-atoll-v1',
      'salt-flats-v1',
      'mesa-buttes-v1',
      'badlands-hoodoos-v1',
      'volcanic-caldera-v1',
      'cloud-forest-v1',
    ]) {
      expect(brashIceBiomeMode({ ...base, generator: gen, star: coolRedStar })).toBe('warm-skip');
      expect(brashIceSkipReason({ ...base, generator: gen, star: coolRedStar }, 50, true)).toBe(
        'warm-skip',
      );
    }

    expect(isBrashIceCoolStar({ ...base, star: coolRedStar })).toBe(true);
    expect(
      isBrashIceCoolStar({
        ...base,
        star: { ...base.star, starClass: 'yellow', luminositySun: 0.6 },
      }),
    ).toBe(true);
    expect(
      isBrashIceCoolStar({
        ...base,
        star: { ...base.star, starClass: 'yellow', luminositySun: 1.0 },
      }),
    ).toBe(false);
    expect(brashIceBiomeMode({ ...base, generator: 'ring-v1', star: coolRedStar })).toBe(
      'cool-selective',
    );
    expect(
      brashIceBiomeMode({
        ...base,
        generator: 'ring-v1',
        star: { ...base.star, starClass: 'yellow', luminositySun: 1.0 },
      }),
    ).toBe('warm-skip');

    expect(brashIceSkipReason(base, 50, false)).toBe('disabled');
    expect(brashIceSkipReason({ ...base, condition: 'wrecked' }, 50, true)).toBe('wrecked');
    expect(brashIceSkipReason(base, BRASH_ICE_MAX_AGL_M + 1, true)).toBe('high-altitude');
    expect(brashIceSkipReason(base, 50, true)).toBe('ok');

    // Dedicated AGL cache regression: steady high-altitude frames execute exact 0 probes,
    // and cross-cell high-altitude flights never corrupt cached ground height!
    const out = new Float32Array(BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_FLOATS);
    const aglCache = new BrashIceCellCache();
    let probeCalls = 0;
    const countingSampler: BrashIceHeightSampler = (_ring, s, _u) => {
      probeCalls += 1;
      return s < 2000 ? -12 : 400;
    };

    const hi1 = packBrashIceInto(
      out,
      aglCache,
      base,
      1200,
      0,
      BRASH_ICE_MAX_AGL_M + 100,
      countingSampler,
      true,
    );
    expect(hi1.skipReason).toBe('high-altitude');
    expect(hi1.probesThisFrame).toBe(1);
    expect(probeCalls).toBe(1);

    const hi2 = packBrashIceInto(
      out,
      aglCache,
      base,
      1202,
      1,
      BRASH_ICE_MAX_AGL_M + 100,
      countingSampler,
      true,
    );
    expect(hi2.skipReason).toBe('high-altitude');
    expect(hi2.cacheHit).toBe(true);
    expect(hi2.probesThisFrame).toBe(0);
    expect(probeCalls).toBe(1);

    // Fly high into cell B (groundH = 400 -> AGL = 2100 - 400 = 1700 <= 1800) then back to cell A
    // (groundH = -12 -> surfaceH = 0 -> AGL = 2100 > 1800): must accurately re-skip high-altitude!
    packBrashIceInto(out, aglCache, base, 2500, 0, 2100, countingSampler, true);
    const backHigh = packBrashIceInto(out, aglCache, base, 1200, 0, 2100, countingSampler, true);
    expect(backHigh.skipReason).toBe('high-altitude');

    // Cold vs warm floe cache + concentric 4-quadrant symmetry around camera!
    const cache = new BrashIceCellCache();
    const lagoonWater: BrashIceHeightSampler = () => -12;
    const coldRes = packBrashIceInto(out, cache, base, 1200, 0, 55, lagoonWater, true);
    expect(coldRes.skipReason).toBe('ok');
    expect(coldRes.visibleCount).toBeGreaterThan(20);
    expect(coldRes.cacheHit).toBe(false);
    expect(coldRes.probesThisFrame).toBeGreaterThan(0);

    const warmRes = packBrashIceInto(out, cache, base, 1202, 1, 55, lagoonWater, true);
    expect(warmRes.skipReason).toBe('ok');
    expect(warmRes.cacheHit).toBe(true);
    expect(warmRes.probesThisFrame).toBe(0);
    expect(warmRes.visibleCount).toBe(coldRes.visibleCount);

    let qPP = 0;
    let qPN = 0;
    let qNP = 0;
    let qNN = 0;
    for (let i = 0; i < warmRes.visibleCount; i++) {
      const idx = i * BRASH_ICE_INSTANCE_FLOATS;
      const dS = out[idx + 0] ?? 0;
      const dU = out[idx + 1] ?? 0;
      const baseZ = out[idx + 2] ?? 0;
      expect(baseZ).toBeGreaterThanOrEqual(0.06);
      expect(baseZ).toBeLessThanOrEqual(0.14);
      if (dS >= 0 && dU >= 0) qPP++;
      else if (dS >= 0 && dU < 0) qPN++;
      else if (dS < 0 && dU >= 0) qNP++;
      else qNN++;
    }
    expect(qPP).toBeGreaterThan(0);
    expect(qPN).toBeGreaterThan(0);
    expect(qNP).toBeGreaterThan(0);
    expect(qNN).toBeGreaterThan(0);

    // Rejects dry land (+5 m), shoal (-0.4 m), and deep open ocean (-50 m).
    for (const hVal of [5.0, -0.4, -50.0]) {
      const badCache = new BrashIceCellCache();
      const res = packBrashIceInto(out, badCache, base, 1200, 0, 55, () => hVal, true);
      expect(res.skipReason).toBe('no-frigid-water');
      expect(res.visibleCount).toBe(0);
    }

    // Wrap-safe seam continuity across s = 0 / circumferenceM.
    expect(wrapDeltaS(10, base.circumferenceM - 10, base.circumferenceM)).toBeCloseTo(20, 6);
    expect(wrapDeltaS(base.circumferenceM - 10, 10, base.circumferenceM)).toBeCloseTo(-20, 6);
    const seamCache = new BrashIceCellCache();
    const seamRes = packBrashIceInto(
      out,
      seamCache,
      base,
      base.circumferenceM - 20,
      0,
      55,
      lagoonWater,
      true,
    );
    expect(seamRes.skipReason).toBe('ok');
    expect(seamRes.visibleCount).toBeGreaterThan(20);

    // O'Neill Option B -8 m structural glass exclusion for BOTH even (6) and odd (3) bands!
    for (const bands of [6, 3]) {
      const cyl: RingSpec = {
        ...base,
        ends: 'caps',
        bands,
        circumferenceM: 20_480,
        radiusM: 20_480 / (2 * Math.PI),
        widthM: 20_000,
      };
      expect(isOneillWindowStrip(cyl, 0.25)).toBe(true);
      expect(isBrashIceInOneillWindow(cyl, cyl.circumferenceM * 0.25, 0)).toBe(true);

      const boundaryS = cyl.circumferenceM / 6;
      expect(isBrashIceInOneillWindow(cyl, boundaryS - 10, 24)).toBe(true);

      const cylCache = new BrashIceCellCache();
      const cylOut = new Float32Array(BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_FLOATS);
      const camS = cyl.circumferenceM * 0.08;
      // Recessed -8 m glass depth everywhere: land strip still gets brash ice,
      // window strips strictly excluded!
      const cylRes = packBrashIceInto(cylOut, cylCache, cyl, camS, 0, 55, () => -8, true, {
        gridRadius: 12,
      });
      expect(cylRes.skipReason).toBe('ok');
      expect(cylRes.visibleCount).toBeGreaterThan(0);
      for (const a of cylCache.anchors) {
        expect(isBrashIceInOneillWindow(cyl, a.absS, a.halfSpanM)).toBe(false);
      }
    }
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA viewport, falls back to depthReadOnly standalone, enforces all 0-draw skips, freezes under reducedMotion, guards stale init, and stays fast', async () => {
    const lagoonWater: BrashIceHeightSampler = () => -12;
    const ring = makeGlacialLagoonRing();
    const pass = createBrashIcePass({ heightSampler: lagoonWater });
    const gpu = makeMockGpu(true);

    // Uninitialized -> 0 draws, 0 writeBuffer.
    pass.encode(makeFrameCtx(gpu.encoder, ring));
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(gpu.counts.drawCount).toBe(0);
    expect(gpu.counts.writeBufferCount).toBe(0);

    await pass.init(gpu.device, ring);
    // Lazy boot: init() compiles 0 GPU resources until warmupGpu() or first active encode().
    expect(pass.getStats().usedF16).toBe(false);
    await pass.warmupGpu();
    expect(pass.getStats().usedF16).toBe(true);

    // 1. Coalesced draw into depth-attached sharedColorPass + HiFi-TAA internal viewport.
    const sharedEnc = gpu.makePassEncoder();
    const shared: SharedColorPass = {
      encoder: sharedEnc,
      hasDepth: true,
    };
    const ctxHigh = makeFrameCtx(gpu.encoder, ring, {
      shared,
      targets: { internalWidth: 960, internalHeight: 540 } as HifiFrameContext['targets'],
    });
    pass.encode(ctxHigh);
    expect(pass.getStats().lastSkipReason).toBe('ok');
    expect(pass.getStats().lastCoalesced).toBe(true);
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.getStats().visibleCount).toBeGreaterThan(0);
    expect(pass.getStats().visibleCount).toBeLessThanOrEqual(BRASH_ICE_MAX_INSTANCES);
    expect(gpu.counts.drawCount).toBe(1);
    expect(gpu.counts.lastDrawVerts).toBe(BRASH_ICE_VERTS_PER_INSTANCE);
    expect(gpu.counts.lastViewport).toEqual([0, 0, 960, 540, 0, 1]);
    expect(gpu.counts.beginRenderPassCount).toBe(0);

    // 2. Warm frame -> 0 probes & low quality caps <= 40.
    gpu.resetCounts();
    pass.encode(makeFrameCtx(gpu.encoder, ring, { shared, quality: 'low' }));
    expect(pass.getStats().cacheHit).toBe(true);
    expect(pass.getStats().probesThisFrame).toBe(0);
    expect(pass.getStats().visibleCount).toBeLessThanOrEqual(BRASH_ICE_LOW_INSTANCES);

    // 3. Standalone depthReadOnly: true fallback when sharedColorPass is absent.
    gpu.resetCounts();
    pass.encode(makeFrameCtx(gpu.encoder, ring));
    expect(pass.getStats().lastCoalesced).toBe(false);
    expect(gpu.counts.beginRenderPassCount).toBe(1);
    expect(gpu.counts.lastRenderPassDesc?.depthStencilAttachment?.depthReadOnly).toBe(true);

    // 4. Exact reducedMotion freeze: animTimeS === 0 across varying timeS.
    pass.setReducedMotion(true);
    pass.encode(makeFrameCtx(gpu.encoder, ring, { shared, timeS: 10 }));
    const uA = new Float32Array(pass.getLastUniforms());
    pass.encode(makeFrameCtx(gpu.encoder, ring, { shared, timeS: 87.5 }));
    const uB = new Float32Array(pass.getLastUniforms());
    expect(uA[0]).toBe(0);
    expect(uB[0]).toBe(0);
    expect(Array.from(uA)).toEqual(Array.from(uB));
    pass.setReducedMotion(false);

    // 5. All strict 0-draw & 0-writeBuffer skips.
    const skipCases: Array<{ label: string; fn: () => void; expected: string }> = [
      {
        label: 'disabled',
        fn: () => {
          pass.setActive(false);
          pass.encode(makeFrameCtx(gpu.encoder, ring, { shared }));
          pass.setActive(true);
        },
        expected: 'disabled',
      },
      {
        label: 'warm-skip',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, makeGlacialLagoonRing({ generator: 'coral-atoll-v1' }), {
              shared,
            }),
          );
        },
        expected: 'warm-skip',
      },
      {
        label: 'wrecked',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, makeGlacialLagoonRing({ condition: 'wrecked' }), { shared }),
          );
        },
        expected: 'wrecked',
      },
      {
        label: 'high-altitude',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, ring, {
              shared,
              viewOverrides: { h: BRASH_ICE_MAX_AGL_M + 40 },
            }),
          );
        },
        expected: 'high-altitude',
      },
      {
        label: 'zero-viewport',
        fn: () => {
          pass.encode(makeFrameCtx(gpu.encoder, ring, { shared, width: 0, height: 0 }));
        },
        expected: 'zero-viewport',
      },
      {
        label: 'no-frigid-water',
        fn: () => {
          pass.setHeightSampler(() => 20);
          pass.encode(makeFrameCtx(gpu.encoder, ring, { shared }));
          pass.setHeightSampler(lagoonWater);
        },
        expected: 'no-frigid-water',
      },
    ];

    for (const sc of skipCases) {
      gpu.resetCounts();
      sc.fn();
      expect(pass.getStats().lastSkipReason, sc.label).toBe(sc.expected);
      expect(gpu.counts.drawCount, sc.label).toBe(0);
      expect(gpu.counts.writeBufferCount, sc.label).toBe(0);
    }

    // 6. Stale init token guard & clean destroy.
    let resolveSlow!: () => void;
    const slowDevice = {
      ...gpu.device,
      createRenderPipelineAsync: () =>
        new Promise((res) => {
          resolveSlow = () => res({});
        }),
    } as unknown as GPUDevice;
    await pass.init(slowDevice, ring);
    const warmupPromise = pass.warmupGpu();
    pass.destroy();
    resolveSlow();
    await warmupPromise;
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(gpu.counts.destroyedBuffers).toBeGreaterThanOrEqual(2);

    // 7. Rule-9 warm CPU pack micro-benchmark (real budget < 0.20 ms/frame; 10x CI cap = 2.0 ms).
    const benchOut = new Float32Array(BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_FLOATS);
    const benchCache = new BrashIceCellCache();
    packBrashIceInto(benchOut, benchCache, ring, 1200, 0, 55, lagoonWater, true);
    let step = 0;
    const timing = await measureBudget(
      () => {
        packBrashIceInto(
          benchOut,
          benchCache,
          ring,
          1200 + (step++ % 5) * 0.2,
          0,
          55,
          lagoonWater,
          true,
          { cellSizeM: BRASH_ICE_CELL_SIZE_M },
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.log(
      `[brash-ice] warm CPU packBrashIceInto = ${timing.normalisedMs.toFixed(4)} ms/frame (budget 0.20 ms)`,
    );
    expect(timing.normalisedMs).toBeLessThan(2.0);
  });

  it('guards unusable standalone encoder before writeBuffer while keeping f16/f32 parity WGSL valid', async () => {
    const f16Wgsl = buildBrashIceShaderWgsl(true);
    const f32Wgsl = BRASH_ICE_SHADER_WGSL;
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).not.toContain('discard;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias bif16 = f32;');

    const gpu = makeMockGpu(true);
    const ring = makeGlacialLagoonRing();
    const pass = createBrashIcePass({ heightSampler: () => -12 });
    await pass.init(gpu.device, ring);

    gpu.resetCounts();
    const badCtx = makeFrameCtx(gpu.encoder, ring);
    badCtx.encoder = {} as unknown as GPUCommandEncoder;
    pass.encode(badCtx);
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(gpu.counts.writeBufferCount).toBe(0);
    expect(gpu.counts.drawCount).toBe(0);

    pass.destroy();
  });

  it('hardens wrapBrashIceAbsS at ts0=1e305, trimmed mixed-case metadata, Metal-3 HDR cap, f16->f32 fallback, coalesced-without-standalone, and 0-byte upload dedup', async () => {
    const ring = makeGlacialLagoonRing();
    const circ = ring.circumferenceM;

    // Overflow-safe circumferential wrap at ts0 = 1e305 & -0 -> 0 normalization.
    const hugeWrapped = wrapBrashIceAbsS({ ts0: 1e305, s: 123.5 }, circ);
    expect(Number.isFinite(hugeWrapped)).toBe(true);
    expect(hugeWrapped).toBeGreaterThanOrEqual(0);
    expect(hugeWrapped).toBeLessThan(circ);
    expect(Object.is(wrapBrashIceAbsS({ ts0: 0, s: -0 }, circ), 0)).toBe(true);
    expect(isBrashIceInOneillWindow(ring, Number.NaN, 12)).toBe(false);

    // Trimmed mixed-case generator, starClass, and wrecked condition / boolean normalization.
    expect(brashIceBiomeMode({ ...ring, generator: '  Glacial-Lagoons-V1  ' })).toBe(
      'glacial-rich',
    );
    expect(brashIceBiomeMode({ ...ring, generator: '  CORAL-ATOLL-V1 ' })).toBe('warm-skip');
    expect(
      isBrashIceCoolStar({
        ...ring,
        star: { ...ring.star, starClass: '  RED ' as never, luminositySun: 1.2 },
      }),
    ).toBe(true);
    expect(brashIceSkipReason({ ...ring, condition: '  Wrecked  ' as never }, 50, true)).toBe(
      'wrecked',
    );
    expect(brashIceSkipReason({ ...ring, wrecked: true } as RingSpec, 50, true)).toBe('wrecked');

    // Static Metal-3 WGSL safety: offscreen cull, hue-preserving clampBrashIceHdr, zero self-equality.
    expect(BRASH_ICE_SHADER_F16_WGSL).toBe(buildBrashIceShaderWgsl(true));
    for (const src of [BRASH_ICE_SHADER_WGSL, BRASH_ICE_SHADER_F16_WGSL]) {
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).toContain('fn clampBrashIceHdr');
      expect(src).toContain('cap / max(peak, 1e-6)');
      expect(src).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
    }

    // shader-f16 -> f32 compile fallback when f16 pipeline compilation rejects.
    const compiledSources: string[] = [];
    let compileAttempt = 0;
    const baseGpu = makeMockGpu(true);
    const fallbackDevice = {
      ...baseGpu.device,
      createShaderModule: ({ code }: { code: string }) => {
        compiledSources.push(code);
        return { code };
      },
      createRenderPipelineAsync: async () => {
        compileAttempt += 1;
        if (compileAttempt === 1) throw new Error('simulated-f16-compile-failure');
        return {};
      },
      createRenderPipeline: () => {
        if (compileAttempt === 1) throw new Error('simulated-f16-sync-failure');
        return {};
      },
    } as unknown as GPUDevice;

    const pass = createBrashIcePass({ heightSampler: () => -12 });
    await pass.init(fallbackDevice, ring);
    expect(compiledSources.length).toBe(0);
    await pass.warmupGpu();
    expect(pass.getStats().usedF16).toBe(false);
    expect(compiledSources.length).toBe(2);
    expect(compiledSources[0]).toContain('enable f16;');
    expect(compiledSources[1]).not.toContain('enable f16;');

    // Coalescing succeeds even when standalone colorView/depthView/encoder are omitted,
    // and negative timeS wraps cleanly into [0, 3600).
    const sharedEnc = baseGpu.makePassEncoder();
    const shared: SharedColorPass = {
      encoder: sharedEnc,
      hasDepth: false,
      hasReadOnlyDepth: true,
    };
    baseGpu.resetCounts();
    pass.encode({
      ring,
      view: { ...emptyViewState(), ts0: 1e305, s: 1200, u: 0, h: 55, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: -25,
      dtS: 1 / 60,
      quality: 'high',
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: shared,
    } as unknown as HifiFrameContext);
    expect(pass.getStats().lastSkipReason).toBe('ok');
    expect(pass.getStats().lastCoalesced).toBe(true);
    expect(pass.getStats().lastUploadedBytes).toBeGreaterThan(0);
    expect(pass.getLastUniforms()[0]).toBeCloseTo(3575, 4);

    // Steady-state reducedMotion dedup: 2nd frame uploads exact 0 bytes (0 writeBuffer calls)!
    pass.setReducedMotion(true);
    pass.encode(makeFrameCtx(baseGpu.encoder, ring, { shared, timeS: 10 }));
    expect(pass.getStats().lastUploadedBytes).toBeGreaterThan(0);
    baseGpu.resetCounts();
    pass.encode(makeFrameCtx(baseGpu.encoder, ring, { shared, timeS: 999 }));
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.getStats().lastUploadedBytes).toBe(0);
    expect(baseGpu.counts.writeBufferCount).toBe(0);
    pass.destroy();
  });
});
