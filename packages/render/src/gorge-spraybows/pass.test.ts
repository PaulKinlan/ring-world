import { emptyViewState, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext, SharedColorPass } from '../frame/hifi-hooks.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import defaultFactory, {
  buildGorgeSpraybowsShaderWgsl,
  createGorgeSpraybowsPass,
  flag,
  GORGE_SPRAYBOWS_PASS_ORDER,
  GORGE_SPRAYBOWS_SHADER_F16_WGSL,
  GORGE_SPRAYBOWS_SHADER_WGSL,
  GorgeSpraybowsPass,
} from './pass.ts';
import {
  GORGE_SPRAYBOWS_CELL_SIZE_M,
  GORGE_SPRAYBOWS_FLAG,
  GORGE_SPRAYBOWS_INSTANCE_FLOATS,
  GORGE_SPRAYBOWS_LOW_INSTANCES,
  GORGE_SPRAYBOWS_MAX_ALT_M,
  GORGE_SPRAYBOWS_MAX_INSTANCES,
  GORGE_SPRAYBOWS_MIN_SUN_ELEV_RAD,
  GORGE_SPRAYBOWS_VERTS_PER_INSTANCE,
  GorgeSpraybowsCellCache,
  type GorgeSpraybowsHeightSampler,
  gorgeSpraybowsBiomeMode,
  gorgeSpraybowsOneillBandPairCount,
  gorgeSpraybowsSkipReason,
  isGorgeSpraybowInOneillWindow,
  packGorgeSpraybowsInto,
  wrapDeltaS,
  wrapGorgeSpraybowsAbsS,
} from './placement.ts';

function makeKarstRing(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    ...debugRing(),
    seed: 506396n,
    generator: 'karst-towers-v1',
    ...overrides,
  };
}

/** Steep sunlit waterfall gorge & karst chasm relief (-4..+60 m with > 25 m cliff drops). */
const steepGorgeSampler: GorgeSpraybowsHeightSampler = (_ring, s, u) =>
  28 + 32 * Math.sin(s * 0.04) * Math.cos(u * 0.04);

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
    h: 45,
    yaw: 0.1,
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

describe('GorgeSpraybowsPass (?flags=gorge-spraybows)', () => {
  it('exposes exact metadata, auto-discovery factory, and unused PASS_ORDER.clouds + 86 (396)', () => {
    expect(flag).toBe(GORGE_SPRAYBOWS_FLAG);
    expect(GORGE_SPRAYBOWS_FLAG).toBe('gorge-spraybows');
    expect(GORGE_SPRAYBOWS_PASS_ORDER).toBe(PASS_ORDER.clouds + 86);
    expect(GORGE_SPRAYBOWS_PASS_ORDER).toBe(396);

    const p = defaultFactory();
    expect(p).toBeInstanceOf(GorgeSpraybowsPass);
    expect(p.name).toBe('gorge-spraybows');
    expect(p.order).toBe(396);
  });

  it('produces safe f32 and f16 WGSL without pow(), derivatives, or inverted smoothsteps', () => {
    const f32Wgsl = buildGorgeSpraybowsShaderWgsl(false);
    const f16Wgsl = buildGorgeSpraybowsShaderWgsl(true);

    expect(f32Wgsl).toBe(GORGE_SPRAYBOWS_SHADER_WGSL);
    expect(f16Wgsl).toBe(GORGE_SPRAYBOWS_SHADER_F16_WGSL);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      expect(src).toContain('cylinderCamRelPos');
      expect(src).toContain('clampGorgeSpraybowsHdr');
      expect(src).toContain('out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);');
      expect(src).not.toContain('out.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      expect(src).not.toMatch(/\bdiscard\b/);
      expect(src).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
      for (const m of src.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        expect(lo).toBeLessThan(hi);
      }
    }
  });

  it('enforces biome/sun/relief gating, warm 0-probe cache, 360-deg concentric symmetry, wrap-safe seam, and O’Neill Option B exclusion (even 6 & odd 3 bands)', () => {
    const base = makeKarstRing();

    for (const gen of [
      'karst-towers-v1',
      'alpine-fjord-v1',
      'cloud-forest-v1',
      'braided-delta-v1',
    ]) {
      expect(gorgeSpraybowsBiomeMode({ ...base, generator: gen })).toBe('gorge-rich');
    }
    for (const gen of [
      'desert-dunes-v1',
      'salt-flats-v1',
      'mesa-buttes-v1',
      'volcanic-caldera-v1',
      'glacial-icecap-v1',
    ]) {
      expect(gorgeSpraybowsBiomeMode({ ...base, generator: gen })).toBe('dry-excluded');
      expect(gorgeSpraybowsSkipReason({ ...base, generator: gen }, 0.4, 0.9, 45, true)).toBe(
        'dry-biome',
      );
    }
    expect(gorgeSpraybowsBiomeMode({ ...base, generator: 'ring-v1' })).toBe('standard');

    expect(gorgeSpraybowsSkipReason(base, 0.4, 0.9, 45, false)).toBe('disabled');
    expect(gorgeSpraybowsSkipReason({ ...base, condition: 'wrecked' }, 0.4, 0.9, 45, true)).toBe(
      'wrecked',
    );
    expect(
      gorgeSpraybowsSkipReason(
        { ...base, atmosphere: { ...base.atmosphere, density: 0.02 } },
        0.4,
        0.9,
        45,
        true,
      ),
    ).toBe('vacuum');
    expect(
      gorgeSpraybowsSkipReason(base, GORGE_SPRAYBOWS_MIN_SUN_ELEV_RAD - 0.02, 0.9, 45, true),
    ).toBe('night');
    expect(gorgeSpraybowsSkipReason(base, 0.4, 0.05, 45, true)).toBe('night');
    expect(gorgeSpraybowsSkipReason(base, 0.4, 0.9, GORGE_SPRAYBOWS_MAX_ALT_M + 1, true)).toBe(
      'high-altitude',
    );
    expect(gorgeSpraybowsSkipReason(base, 0.4, 0.9, 45, true)).toBe('ok');

    const out = new Float32Array(GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS);
    const cache = new GorgeSpraybowsCellCache();

    const coldRes = packGorgeSpraybowsInto(
      out,
      cache,
      base,
      1200,
      0,
      45,
      0.42,
      0.95,
      steepGorgeSampler,
      true,
    );
    expect(coldRes.skipReason).toBe('ok');
    expect(coldRes.visibleCount).toBeGreaterThan(12);
    expect(coldRes.cacheHit).toBe(false);
    expect(coldRes.probesThisFrame).toBeGreaterThan(0);

    // Warm-frame 0-probe cache hit + concentric 4-quadrant symmetry around camera!
    const warmRes = packGorgeSpraybowsInto(
      out,
      cache,
      base,
      1202,
      1,
      45,
      0.42,
      0.95,
      steepGorgeSampler,
      true,
    );
    expect(warmRes.skipReason).toBe('ok');
    expect(warmRes.cacheHit).toBe(true);
    expect(warmRes.probesThisFrame).toBe(0);
    expect(warmRes.visibleCount).toBe(coldRes.visibleCount);

    let qPP = 0;
    let qPN = 0;
    let qNP = 0;
    let qNN = 0;
    for (let i = 0; i < warmRes.visibleCount; i++) {
      const idx = i * GORGE_SPRAYBOWS_INSTANCE_FLOATS;
      const dS = out[idx + 0] ?? 0;
      const dU = out[idx + 1] ?? 0;
      if (dS >= 0 && dU >= 0) qPP++;
      else if (dS >= 0 && dU < 0) qPN++;
      else if (dS < 0 && dU >= 0) qNP++;
      else qNN++;
    }
    expect(qPP).toBeGreaterThan(0);
    expect(qPN).toBeGreaterThan(0);
    expect(qNP).toBeGreaterThan(0);
    expect(qNN).toBeGreaterThan(0);

    // Flat plain (+10 m) & deep flat ocean (-25 m) have zero steep gorge relief -> no-gorges!
    for (const hVal of [10, -25, 200]) {
      const flatCache = new GorgeSpraybowsCellCache();
      const res = packGorgeSpraybowsInto(
        out,
        flatCache,
        base,
        1200,
        0,
        45,
        0.42,
        0.95,
        () => hVal,
        true,
      );
      expect(res.skipReason).toBe('no-gorges');
      expect(res.visibleCount).toBe(0);
    }

    // Wrap-safe seam continuity across s = 0 / circumferenceM.
    expect(wrapDeltaS(10, base.circumferenceM - 10, base.circumferenceM)).toBeCloseTo(20, 6);
    expect(wrapDeltaS(base.circumferenceM - 10, 10, base.circumferenceM)).toBeCloseTo(-20, 6);
    const seamCache = new GorgeSpraybowsCellCache();
    const seamRes = packGorgeSpraybowsInto(
      out,
      seamCache,
      base,
      base.circumferenceM - 20,
      0,
      45,
      0.42,
      0.95,
      steepGorgeSampler,
      true,
    );
    expect(seamRes.skipReason).toBe('ok');
    expect(seamRes.visibleCount).toBeGreaterThan(12);

    // O'Neill Option B exclusion for BOTH even (6) and odd (3) bands at center & span edge!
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
      expect(isGorgeSpraybowInOneillWindow(cyl, cyl.circumferenceM * 0.25, 0)).toBe(true);

      const boundaryS = cyl.circumferenceM / 6;
      expect(isGorgeSpraybowInOneillWindow(cyl, boundaryS - 12, 30)).toBe(true);

      const cylCache = new GorgeSpraybowsCellCache();
      const cylOut = new Float32Array(
        GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
      );
      const camS = cyl.circumferenceM * 0.08;
      const cylRes = packGorgeSpraybowsInto(
        cylOut,
        cylCache,
        cyl,
        camS,
        0,
        45,
        0.42,
        0.95,
        steepGorgeSampler,
        true,
        { gridRadius: 12 },
      );
      expect(cylRes.skipReason).toBe('ok');
      expect(cylRes.visibleCount).toBeGreaterThan(0);
      for (const a of cylCache.anchors) {
        expect(isGorgeSpraybowInOneillWindow(cyl, a.absS, a.halfWidthM)).toBe(false);
      }
    }
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA viewport, falls back to depthReadOnly standalone, enforces all 0-draw skips, freezes under reducedMotion, guards stale init, and stays fast', async () => {
    const ring = makeKarstRing();
    const pass = createGorgeSpraybowsPass({ heightSampler: steepGorgeSampler });
    pass.setDebugOverride({ sunDir: [0.85, 0.22, 0.45], sunVisible: 0.95, skyLight: 0.9 });
    const gpu = makeMockGpu(true);

    // Uninitialized -> 0 draws, 0 writeBuffer.
    pass.encode(makeFrameCtx(gpu.encoder, ring));
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(gpu.counts.drawCount).toBe(0);
    expect(gpu.counts.writeBufferCount).toBe(0);

    await pass.init(gpu.device, ring);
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
    expect(pass.getStats().visibleCount).toBeLessThanOrEqual(GORGE_SPRAYBOWS_MAX_INSTANCES);
    expect(gpu.counts.drawCount).toBe(1);
    expect(gpu.counts.lastDrawVerts).toBe(GORGE_SPRAYBOWS_VERTS_PER_INSTANCE);
    expect(gpu.counts.lastViewport).toEqual([0, 0, 960, 540, 0, 1]);
    expect(gpu.counts.beginRenderPassCount).toBe(0);

    // 2. Warm frame -> 0 probes & low quality caps <= 24.
    gpu.resetCounts();
    pass.encode(makeFrameCtx(gpu.encoder, ring, { shared, quality: 'low' }));
    expect(pass.getStats().cacheHit).toBe(true);
    expect(pass.getStats().probesThisFrame).toBe(0);
    expect(pass.getStats().visibleCount).toBeLessThanOrEqual(GORGE_SPRAYBOWS_LOW_INSTANCES);

    // 3. Standalone depthReadOnly: true fallback when sharedColorPass is absent.
    gpu.resetCounts();
    pass.encode(makeFrameCtx(gpu.encoder, ring));
    expect(pass.getStats().lastCoalesced).toBe(false);
    expect(gpu.counts.beginRenderPassCount).toBe(1);
    expect(gpu.counts.lastRenderPassDesc?.depthStencilAttachment?.depthReadOnly).toBe(true);

    // 4. Exact reducedMotion freeze & 0-byte steady-state uniform/instance dedup across varying timeS.
    pass.setReducedMotion(true);
    gpu.resetCounts();
    pass.encode(makeFrameCtx(gpu.encoder, ring, { shared, timeS: 10 }));
    const uA = new Float32Array(pass.getLastUniforms());
    const writesAfterFirst = gpu.counts.writeBufferCount;
    expect(writesAfterFirst).toBeGreaterThanOrEqual(1);
    expect(pass.getStats().lastUploadedBytes).toBeGreaterThan(0);
    pass.encode(makeFrameCtx(gpu.encoder, ring, { shared, timeS: 87.5 }));
    const uB = new Float32Array(pass.getLastUniforms());
    expect(uA[2]).toBe(0);
    expect(uB[2]).toBe(0);
    expect(Array.from(uA)).toEqual(Array.from(uB));
    expect(gpu.counts.writeBufferCount).toBe(writesAfterFirst);
    expect(pass.getStats().lastUploadedBytes).toBe(0);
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
        label: 'dry-biome',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, makeKarstRing({ generator: 'desert-dunes-v1' }), { shared }),
          );
        },
        expected: 'dry-biome',
      },
      {
        label: 'vacuum',
        fn: () => {
          pass.encode(
            makeFrameCtx(
              gpu.encoder,
              makeKarstRing({ atmosphere: { ...ring.atmosphere, density: 0.01 } }),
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
            makeFrameCtx(gpu.encoder, makeKarstRing({ condition: 'wrecked' }), { shared }),
          );
        },
        expected: 'wrecked',
      },
      {
        label: 'night',
        fn: () => {
          pass.setDebugOverride({ sunDir: [0.9, 0.1, -0.25], sunVisible: 0 });
          pass.encode(makeFrameCtx(gpu.encoder, ring, { shared }));
          pass.setDebugOverride({ sunDir: [0.85, 0.22, 0.45], sunVisible: 0.95 });
        },
        expected: 'night',
      },
      {
        label: 'high-altitude',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, ring, {
              shared,
              viewOverrides: { h: GORGE_SPRAYBOWS_MAX_ALT_M + 40 },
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
        label: 'no-gorges',
        fn: () => {
          pass.setHeightSampler(() => 12);
          pass.encode(makeFrameCtx(gpu.encoder, ring, { shared }));
          pass.setHeightSampler(steepGorgeSampler);
        },
        expected: 'no-gorges',
      },
    ];

    for (const sc of skipCases) {
      gpu.resetCounts();
      sc.fn();
      expect(pass.getStats().lastSkipReason, sc.label).toBe(sc.expected);
      expect(gpu.counts.drawCount, sc.label).toBe(0);
      expect(gpu.counts.writeBufferCount, sc.label).toBe(0);
    }

    // 5b. Non-coalesced encoder without beginRenderPass skips safely; coalesced path needs no colorView.
    gpu.resetCounts();
    pass.encode(makeFrameCtx(gpu.encoder, ring, { encoder: {} as GPUCommandEncoder }));
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(gpu.counts.writeBufferCount).toBe(0);
    pass.encode(
      makeFrameCtx(gpu.encoder, ring, {
        colorView: undefined as unknown as GPUTextureView,
        encoder: {} as GPUCommandEncoder,
        shared,
      }),
    );
    expect(pass.getStats().lastCoalesced).toBe(true);
    expect(pass.getStats().drawCalls).toBe(1);

    // 6. Stale init token guard & clean destroy.
    let resolveSlow!: () => void;
    const slowDevice = {
      ...gpu.device,
      createRenderPipelineAsync: () =>
        new Promise((res) => {
          resolveSlow = () => res({});
        }),
    } as unknown as GPUDevice;
    const initPromise = pass.init(slowDevice, ring);
    pass.destroy();
    resolveSlow();
    await initPromise;
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(gpu.counts.destroyedBuffers).toBeGreaterThanOrEqual(2);

    // 7. Rule-9 warm CPU pack micro-benchmark (real budget < 0.20 ms/frame; 10x CI cap = 2.0 ms).
    const benchOut = new Float32Array(
      GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
    );
    const benchCache = new GorgeSpraybowsCellCache();
    packGorgeSpraybowsInto(
      benchOut,
      benchCache,
      ring,
      1200,
      0,
      45,
      0.42,
      0.95,
      steepGorgeSampler,
      true,
    );
    let step = 0;
    const timing = await measureBudget(
      () => {
        packGorgeSpraybowsInto(
          benchOut,
          benchCache,
          ring,
          1200 + (step++ % 5) * 0.2,
          0,
          45,
          0.42,
          0.95,
          steepGorgeSampler,
          true,
          { cellSizeM: GORGE_SPRAYBOWS_CELL_SIZE_M },
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.log(
      `[gorge-spraybows] warm CPU packGorgeSpraybowsInto = ${timing.normalisedMs.toFixed(4)} ms/frame (budget 0.20 ms)`,
    );
    expect(timing.normalisedMs).toBeLessThan(2.0);
  });

  it('handles overflow-safe ts0 wrapping, defaulted oneill-banded-v1 & mixed-case generators, and async-to-sync + shader-f16 fallback', async () => {
    const base = makeKarstRing();
    const wrappedExtreme = wrapGorgeSpraybowsAbsS({ ts0: 1e305, s: 125.5 }, base.circumferenceM);
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeGreaterThanOrEqual(0);
    expect(wrappedExtreme).toBeLessThan(base.circumferenceM);
    expect(Object.is(wrapGorgeSpraybowsAbsS({ ts0: 0, s: -0 }, base.circumferenceM), 0)).toBe(true);

    expect(gorgeSpraybowsBiomeMode({ ...base, generator: '  Desert-Dunes-V1  ' })).toBe(
      'dry-excluded',
    );
    expect(gorgeSpraybowsBiomeMode({ ...base, generator: '  KARST-TOWERS-V1 ' })).toBe(
      'gorge-rich',
    );

    const defaultedOneill: RingSpec = {
      ...base,
      ends: 'caps',
      bands: undefined,
      generator: '  ONeill-Banded-V1 ',
      circumferenceM: 20_480,
      radiusM: 20_480 / (2 * Math.PI),
      widthM: 20_000,
    };
    expect(gorgeSpraybowsOneillBandPairCount(defaultedOneill)).toBe(3);
    expect(
      gorgeSpraybowsOneillBandPairCount({ ...defaultedOneill, bands: 40 }),
    ).toBeLessThanOrEqual(12);
    expect(gorgeSpraybowsOneillBandPairCount({ ...defaultedOneill, bands: 1 })).toBe(0);
    expect(
      isGorgeSpraybowInOneillWindow(defaultedOneill, defaultedOneill.circumferenceM * 0.25, 0),
    ).toBe(true);

    // Async-to-sync and shader-f16 -> f32 fallback in init().
    const shaderCodes: string[] = [];
    const fallbackGpu = makeMockGpu(true);
    fallbackGpu.device.createShaderModule = ((desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return {};
    }) as unknown as GPUDevice['createShaderModule'];
    fallbackGpu.device.createRenderPipelineAsync = (async () => {
      throw new Error('async pipeline failed');
    }) as unknown as GPUDevice['createRenderPipelineAsync'];
    let syncAttempts = 0;
    fallbackGpu.device.createRenderPipeline = (() => {
      syncAttempts += 1;
      if (syncAttempts === 1) throw new Error('f16 pipeline rejected');
      return {};
    }) as unknown as GPUDevice['createRenderPipeline'];

    const fbPass = createGorgeSpraybowsPass({ heightSampler: steepGorgeSampler });
    await fbPass.init(fallbackGpu.device, base);
    expect(fbPass.getStats().usedF16).toBe(false);
    expect(shaderCodes[0]).toContain('enable f16;');
    expect(shaderCodes[1]).not.toContain('enable f16;');
    fbPass.destroy();
  });
});
