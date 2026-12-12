import { emptyViewState, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext, SharedColorPass } from '../frame/hifi-hooks.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import defaultFactory, {
  buildSeaSmokeShaderWgsl,
  createSeaSmokePass,
  deviceHasShaderF16,
  flag,
  SEA_SMOKE_HDR_CAP,
  SEA_SMOKE_PASS_ORDER,
  SEA_SMOKE_SHADER_F16_WGSL,
  SEA_SMOKE_SHADER_WGSL,
  SeaSmokePass,
} from './pass.ts';
import {
  isSeaSmokeCoolStar,
  isSeaSmokeInOneillWindow,
  isSeaSmokePosInOneillWindow,
  packSeaSmokeInto,
  SEA_SMOKE_CELL_SIZE_M,
  SEA_SMOKE_FLAG,
  SEA_SMOKE_INSTANCE_FLOATS,
  SEA_SMOKE_LOW_INSTANCES,
  SEA_SMOKE_MAX_ALT_M,
  SEA_SMOKE_MAX_HEIGHT_M,
  SEA_SMOKE_MAX_INSTANCES,
  SEA_SMOKE_MIN_HEIGHT_M,
  SEA_SMOKE_VERTS_PER_INSTANCE,
  SeaSmokeCellCache,
  type SeaSmokeHeightSampler,
  seaSmokeBiomeMode,
  seaSmokeOneillBandPairCount,
  seaSmokeSkipReason,
  wrapDeltaS,
} from './placement.ts';

function stripWgslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function makeFjordRing(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    ...debugRing(),
    seed: 506385n,
    generator: 'alpine-fjord-v1',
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
    h: 24,
    yaw: 0.2,
    pitch: -0.1,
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

describe('SeaSmokePass (?flags=sea-smoke)', () => {
  it('exposes exact metadata, auto-discovery factory, and unused PASS_ORDER.clouds + 75 (385)', () => {
    expect(flag).toBe(SEA_SMOKE_FLAG);
    expect(SEA_SMOKE_FLAG).toBe('sea-smoke');
    expect(SEA_SMOKE_PASS_ORDER).toBe(PASS_ORDER.clouds + 75);
    expect(SEA_SMOKE_PASS_ORDER).toBe(385);

    const p = defaultFactory();
    expect(p).toBeInstanceOf(SeaSmokePass);
    expect(p.name).toBe('sea-smoke');
    expect(p.order).toBe(385);
  });

  it('produces safe f32 and f16 WGSL without discard;, pow(), derivatives, or inverted smoothsteps', () => {
    const f32Wgsl = buildSeaSmokeShaderWgsl(false);
    const f16Wgsl = SEA_SMOKE_SHADER_F16_WGSL;

    expect(f32Wgsl).toBe(SEA_SMOKE_SHADER_WGSL);
    expect(f16Wgsl).toBe(buildSeaSmokeShaderWgsl(true));
    expect(SEA_SMOKE_HDR_CAP).toBe(0.3);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(deviceHasShaderF16(makeMockGpu(true).device)).toBe(true);
    expect(deviceHasShaderF16(makeMockGpu(false).device)).toBe(false);

    for (const src of [f32Wgsl, f16Wgsl]) {
      const stripped = stripWgslComments(src);
      expect(src).toContain('cylinderCamRelPos');
      expect(stripped).not.toContain('discard;');
      expect(stripped).toContain('SS_HDR_CAP');
      expect(stripped).toContain('clampSeaSmokeHdr');
      expect(stripped).not.toContain('normalize(');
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

  it('enforces generator & cool-star biome gating, depth band (-60..-1.5 m), warm 0-probe cache, 360-deg concentric symmetry, wrap-safe seam, and O’Neill Option B exclusion (even 6 & odd 3 bands)', () => {
    const base = makeFjordRing();
    expect(seaSmokeBiomeMode({ ...base, generator: 'glacial-icecap-v1' })).toBe('polar-rich');
    expect(seaSmokeBiomeMode({ ...base, generator: 'alpine-fjord-v1' })).toBe('polar-rich');

    // Non-polar warm/arid/volcanic/tropical generators strictly skip even under cool red stars.
    const coolRedStar = { ...base.star, starClass: 'red', luminositySun: 0.2 };
    for (const gen of [
      'desert-dunes-v1',
      'coral-atoll-v1',
      'mesa-buttes-v1',
      'salt-flats-v1',
      'volcanic-caldera-v1',
      'cloud-forest-v1',
    ]) {
      expect(seaSmokeBiomeMode({ ...base, generator: gen, star: coolRedStar })).toBe('non-polar');
    }

    // Other generators qualify selectively only under cool stars.
    expect(isSeaSmokeCoolStar({ ...base, star: coolRedStar })).toBe(true);
    expect(
      isSeaSmokeCoolStar({
        ...base,
        star: { ...base.star, starClass: 'orange', luminositySun: 0.5 },
      }),
    ).toBe(true);
    expect(
      isSeaSmokeCoolStar({
        ...base,
        star: { ...base.star, starClass: 'yellow', luminositySun: 1.0 },
      }),
    ).toBe(false);
    expect(seaSmokeBiomeMode({ ...base, generator: 'ring-v1', star: coolRedStar })).toBe(
      'selective',
    );
    expect(
      seaSmokeBiomeMode({
        ...base,
        generator: 'ring-v1',
        star: { ...base.star, starClass: 'yellow', luminositySun: 1.0 },
      }),
    ).toBe('non-polar');

    // Fast-skip reasons.
    expect(seaSmokeSkipReason(base, 25, false)).toBe('inactive');
    expect(seaSmokeSkipReason({ ...base, condition: 'wrecked' }, 25, true)).toBe('wrecked');
    expect(
      seaSmokeSkipReason({ ...base, atmosphere: { ...base.atmosphere, density: 0.02 } }, 25, true),
    ).toBe('vacuum');
    expect(seaSmokeSkipReason({ ...base, generator: 'desert-dunes-v1' }, 25, true)).toBe(
      'non-polar',
    );
    expect(seaSmokeSkipReason(base, SEA_SMOKE_MAX_ALT_M + 1, true)).toBe('high-altitude');
    expect(seaSmokeSkipReason(base, 25, true)).toBe('ok');

    // Depth band gating: accepts -12 m, rejects land (+4 m), shoals (-0.5 m), abyss (-75 m).
    const out = new Float32Array(SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS);
    const cache = new SeaSmokeCellCache();
    const fjordWater: SeaSmokeHeightSampler = () => -12;
    const coldRes = packSeaSmokeInto(out, cache, base, 1200, 0, 24, fjordWater, true);
    expect(coldRes.skipReason).toBe('ok');
    expect(coldRes.visibleCount).toBeGreaterThan(16);
    expect(coldRes.cacheHit).toBe(false);
    expect(coldRes.probesThisFrame).toBeGreaterThan(0);
    const coldVisible = coldRes.visibleCount;

    // Warm-frame 0-probe cache hit + concentric 4-quadrant symmetry around camera!
    const warmRes = packSeaSmokeInto(out, cache, base, 1202, 1, 24, fjordWater, true);
    expect(warmRes).toBe(cache.result);
    expect(warmRes.skipReason).toBe('ok');
    expect(warmRes.cacheHit).toBe(true);
    expect(warmRes.probesThisFrame).toBe(0);
    expect(warmRes.visibleCount).toBe(coldVisible);

    let qPP = 0;
    let qPN = 0;
    let qNP = 0;
    let qNN = 0;
    for (let i = 0; i < warmRes.visibleCount; i++) {
      const idx = i * SEA_SMOKE_INSTANCE_FLOATS;
      const dS = out[idx + 0] ?? 0;
      const dU = out[idx + 1] ?? 0;
      const heightM = out[idx + 4] ?? 0;
      expect(heightM).toBeGreaterThanOrEqual(SEA_SMOKE_MIN_HEIGHT_M);
      expect(heightM).toBeLessThanOrEqual(SEA_SMOKE_MAX_HEIGHT_M);
      if (dS >= 0 && dU >= 0) qPP++;
      else if (dS >= 0 && dU < 0) qPN++;
      else if (dS < 0 && dU >= 0) qNP++;
      else qNN++;
    }
    expect(qPP).toBeGreaterThan(0);
    expect(qPN).toBeGreaterThan(0);
    expect(qNP).toBeGreaterThan(0);
    expect(qNN).toBeGreaterThan(0);

    // Rejects dry land, shallow shoal (-0.5 m), and deep abyss (-75 m).
    for (const hVal of [4.0, -0.5, -75.0]) {
      const badCache = new SeaSmokeCellCache();
      const res = packSeaSmokeInto(out, badCache, base, 1200, 0, 24, () => hVal, true);
      expect(res.skipReason).toBe('no-fjord-water');
      expect(res.visibleCount).toBe(0);
    }

    // Wrap-safe seam continuity across s = 0 / circumferenceM.
    expect(wrapDeltaS(10, base.circumferenceM - 10, base.circumferenceM)).toBeCloseTo(20, 6);
    expect(wrapDeltaS(base.circumferenceM - 10, 10, base.circumferenceM)).toBeCloseTo(-20, 6);
    const seamCache = new SeaSmokeCellCache();
    const seamRes = packSeaSmokeInto(
      out,
      seamCache,
      base,
      base.circumferenceM - 20,
      0,
      24,
      fjordWater,
      true,
    );
    expect(seamRes.skipReason).toBe('ok');
    expect(seamRes.visibleCount).toBeGreaterThan(16);

    // O'Neill Option B exclusion for even (6), odd (3), and defaulted capped oneill-banded-v1!
    for (const bands of [6, 3]) {
      const cyl: RingSpec = {
        ...base,
        ends: 'caps',
        bands,
        circumferenceM: 20_480,
        radiusM: 20_480 / (2 * Math.PI),
        widthM: 20_000,
      };
      expect(seaSmokeOneillBandPairCount(cyl)).toBe(3);
      // Window midpoint around sNorm = 0.25 (odd band 1 of 6) must be excluded.
      expect(isOneillWindowStrip(cyl, 0.25)).toBe(true);
      expect(isSeaSmokeInOneillWindow(cyl, cyl.circumferenceM * 0.25, 0)).toBe(true);
      expect(isSeaSmokePosInOneillWindow(cyl, { ts0: 0, s: cyl.circumferenceM * 0.25 }, 0)).toBe(
        true,
      );

      // Edge-margin check: land point just outside window boundary is excluded when halfSpan overlaps.
      const boundaryS = cyl.circumferenceM / 6;
      expect(isSeaSmokeInOneillWindow(cyl, boundaryS - 10, 24)).toBe(true);

      // Pack across the cylinder and confirm zero anchors land inside any Option B window strip.
      const cylCache = new SeaSmokeCellCache();
      const cylOut = new Float32Array(SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS);
      const camS = cyl.circumferenceM * 0.08; // center of land strip 0
      const cylRes = packSeaSmokeInto(cylOut, cylCache, cyl, camS, 0, 24, fjordWater, true, {
        gridRadius: 12,
      });
      expect(cylRes.skipReason).toBe('ok');
      expect(cylRes.visibleCount).toBeGreaterThan(0);
      for (const a of cylCache.anchors) {
        expect(isSeaSmokeInOneillWindow(cyl, a.absS, a.halfWidthM)).toBe(false);
      }
    }

    const defaultedOptionB: RingSpec = {
      ...base,
      ends: 'caps',
      bands: undefined,
      generator: '  Oneill-Banded-V1 ',
      star: coolRedStar,
      circumferenceM: 20_480,
      radiusM: 20_480 / (2 * Math.PI),
      widthM: 20_000,
    };
    const optionA: RingSpec = { ...defaultedOptionB, bands: 1 };
    const openRing: RingSpec = { ...defaultedOptionB, ends: 'rim' };
    expect(seaSmokeOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(seaSmokeOneillBandPairCount(optionA)).toBe(0);
    expect(seaSmokeOneillBandPairCount(openRing)).toBe(0);
    expect(isSeaSmokeInOneillWindow(defaultedOptionB, defaultedOptionB.circumferenceM * 0.25)).toBe(
      true,
    );
    expect(isSeaSmokeInOneillWindow(optionA, optionA.circumferenceM * 0.25)).toBe(false);
    expect(isSeaSmokeInOneillWindow(openRing, openRing.circumferenceM * 0.25)).toBe(false);
    expect(seaSmokeBiomeMode({ ...base, generator: '  Alpine-Fjord-V1 ' })).toBe('polar-rich');
    expect(seaSmokeBiomeMode({ ...base, generator: '  Desert-Dunes-V1 ', star: coolRedStar })).toBe(
      'non-polar',
    );
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA viewport, falls back to depthReadOnly standalone, enforces all 0-draw skips, freezes under reducedMotion, guards stale init, and stays fast', async () => {
    const fjordWater: SeaSmokeHeightSampler = () => -14;
    const ring = makeFjordRing();
    const pass = createSeaSmokePass({ heightSampler: fjordWater });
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
    expect(pass.getStats().visibleCount).toBeLessThanOrEqual(SEA_SMOKE_MAX_INSTANCES);
    expect(gpu.counts.drawCount).toBe(1);
    expect(gpu.counts.lastDrawVerts).toBe(SEA_SMOKE_VERTS_PER_INSTANCE);
    expect(gpu.counts.lastViewport).toEqual([0, 0, 960, 540, 0, 1]);
    expect(gpu.counts.beginRenderPassCount).toBe(0);

    // 2. Warm frame -> 0 probes & low quality caps <= 32.
    gpu.resetCounts();
    pass.encode(makeFrameCtx(gpu.encoder, ring, { shared, quality: 'low' }));
    expect(pass.getStats().cacheHit).toBe(true);
    expect(pass.getStats().probesThisFrame).toBe(0);
    expect(pass.getStats().visibleCount).toBeLessThanOrEqual(SEA_SMOKE_LOW_INSTANCES);

    // 3. Standalone depthReadOnly: true fallback when sharedColorPass is absent.
    gpu.resetCounts();
    pass.encode(
      makeFrameCtx(gpu.encoder, ring, {
        width: 1280,
        height: 720,
        targets: { internalWidth: 640, internalHeight: 360 } as HifiFrameContext['targets'],
      }),
    );
    expect(pass.getStats().lastCoalesced).toBe(false);
    expect(gpu.counts.beginRenderPassCount).toBe(1);
    expect(gpu.counts.lastViewport).toEqual([0, 0, 640, 360, 0, 1]);
    expect(gpu.counts.lastRenderPassDesc?.depthStencilAttachment?.depthReadOnly).toBe(true);

    // 4. Exact reducedMotion freeze: animTimeS === 0, frozen lightAtInto, and 0-byte steady-state upload skip across varying timeS.
    pass.setReducedMotion(true);
    gpu.resetCounts();
    pass.encode(
      makeFrameCtx(gpu.encoder, ring, { shared, timeS: 10, viewOverrides: { timeS: 10 } }),
    );
    const uA = new Float32Array(pass.getLastUniforms());
    expect(pass.getStats().lastUploadedBytes).toBeGreaterThan(0);
    gpu.resetCounts();
    pass.encode(
      makeFrameCtx(gpu.encoder, ring, { shared, timeS: 87.5, viewOverrides: { timeS: 900 } }),
    );
    const uB = new Float32Array(pass.getLastUniforms());
    expect(uA[2]).toBe(0);
    expect(uB[2]).toBe(0);
    expect(Array.from(uA)).toEqual(Array.from(uB));
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.getStats().lastUploadedBytes).toBe(0);
    expect(gpu.counts.writeBufferCount).toBe(0);
    pass.setReducedMotion(false);

    // 4b. Read-only depth sharedColorPass without standalone colorView/depthView/encoder still coalesces!
    gpu.resetCounts();
    pass.encode({
      ...makeFrameCtx(gpu.encoder, ring, {
        shared: { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: true },
      }),
      colorView: undefined,
      depthView: undefined,
      encoder: undefined,
    } as unknown as HifiFrameContext);
    expect(pass.getStats().lastSkipReason).toBe('ok');
    expect(pass.getStats().lastCoalesced).toBe(true);
    expect(pass.getStats().drawCalls).toBe(1);
    expect(gpu.counts.drawCount).toBe(1);

    // 4c. createRenderPipelineAsync rejection falls back cleanly to sync createRenderPipeline.
    const fbGpu = makeMockGpu(false);
    const fbDevice = {
      ...fbGpu.device,
      createRenderPipelineAsync: async () => {
        throw new Error('async pipeline failed');
      },
    } as unknown as GPUDevice;
    const fbPass = createSeaSmokePass({ heightSampler: fjordWater });
    await fbPass.init(fbDevice, ring);
    expect(fbPass.getStats().lastSkipReason).toBe('ok');
    expect(fbPass.getStats().usedF16).toBe(false);
    fbPass.destroy();
    expect(fbPass.getStats().lastUploadedBytes).toBe(0);

    // 5. All strict 0-draw & 0-writeBuffer skips.
    const skipCases: Array<{ label: string; fn: () => void; expected: string }> = [
      {
        label: 'inactive',
        fn: () => {
          pass.setActive(false);
          pass.encode(makeFrameCtx(gpu.encoder, ring, { shared }));
          pass.setActive(true);
        },
        expected: 'inactive',
      },
      {
        label: 'non-polar',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, makeFjordRing({ generator: 'desert-dunes-v1' }), { shared }),
          );
        },
        expected: 'non-polar',
      },
      {
        label: 'vacuum',
        fn: () => {
          pass.encode(
            makeFrameCtx(
              gpu.encoder,
              makeFjordRing({ atmosphere: { ...ring.atmosphere, density: 0.01 } }),
              { shared },
            ),
          );
        },
        expected: 'vacuum',
      },
      {
        label: 'wrecked',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, makeFjordRing({ condition: 'wrecked' }), { shared }),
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
              viewOverrides: { h: SEA_SMOKE_MAX_ALT_M + 20 },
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
        label: 'no-fjord-water',
        fn: () => {
          pass.setHeightSampler(() => 15);
          pass.encode(makeFrameCtx(gpu.encoder, ring, { shared }));
          pass.setHeightSampler(fjordWater);
        },
        expected: 'no-fjord-water',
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
    const benchOut = new Float32Array(SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS);
    const benchCache = new SeaSmokeCellCache();
    packSeaSmokeInto(benchOut, benchCache, ring, 1200, 0, 24, fjordWater, true);
    let step = 0;
    const timing = await measureBudget(
      () => {
        packSeaSmokeInto(
          benchOut,
          benchCache,
          ring,
          1200 + (step++ % 5) * 0.2,
          0,
          24,
          fjordWater,
          true,
          { cellSizeM: SEA_SMOKE_CELL_SIZE_M },
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.log(
      `[sea-smoke] warm CPU packSeaSmokeInto = ${timing.normalisedMs.toFixed(4)} ms/frame (budget 0.20 ms)`,
    );
    expect(timing.normalisedMs).toBeLessThan(2.0);
  });
});
