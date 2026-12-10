import { emptyViewState, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext, SharedColorPass } from '../frame/hifi-hooks.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import defaultFactory, {
  buildLangmuirFoamShaderWgsl,
  createLangmuirFoamPass,
  flag,
  LANGMUIR_FOAM_PASS_ORDER,
  LANGMUIR_FOAM_SHADER_WGSL,
  LangmuirFoamPass,
} from './pass.ts';
import {
  isLangmuirFoamAridBiome,
  isLangmuirFoamInOneillWindow,
  LANGMUIR_FOAM_CELL_SIZE_M,
  LANGMUIR_FOAM_FLAG,
  LANGMUIR_FOAM_INSTANCE_FLOATS,
  LANGMUIR_FOAM_LOW_INSTANCES,
  LANGMUIR_FOAM_MAX_ALT_M,
  LANGMUIR_FOAM_MAX_INSTANCES,
  LANGMUIR_FOAM_MIN_WIND_MPS,
  LANGMUIR_FOAM_VERTS_PER_INSTANCE,
  LangmuirFoamCellCache,
  type LangmuirFoamHeightSampler,
  langmuirFoamSkipReason,
  packLangmuirFoamInto,
  resolveLangmuirWindInto,
  wrapDeltaS,
} from './placement.ts';

function makeOceanRing(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    ...debugRing(),
    seed: 506391n,
    generator: 'ring-v1',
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
  const bglEntries: GPUBindGroupLayoutEntry[][] = [];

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
    createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
      bglEntries.push(Array.from(desc.entries));
      return {};
    },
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
        bglEntries,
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
    h: 180,
    yaw: 0.15,
    pitch: -0.3,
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

describe('LangmuirFoamPass (?flags=langmuir-foam)', () => {
  it('exposes exact metadata, auto-discovery factory, and unused PASS_ORDER.clouds + 81 (391)', () => {
    expect(flag).toBe(LANGMUIR_FOAM_FLAG);
    expect(LANGMUIR_FOAM_FLAG).toBe('langmuir-foam');
    expect(LANGMUIR_FOAM_PASS_ORDER).toBe(PASS_ORDER.clouds + 81);
    expect(LANGMUIR_FOAM_PASS_ORDER).toBe(391);

    const p = defaultFactory();
    expect(p).toBeInstanceOf(LangmuirFoamPass);
    expect(p.name).toBe('langmuir-foam');
    expect(p.order).toBe(391);
  });

  it('produces safe f32 and f16 WGSL without pow(), derivatives, or inverted smoothsteps', () => {
    const f32Wgsl = buildLangmuirFoamShaderWgsl(false);
    const f16Wgsl = buildLangmuirFoamShaderWgsl(true);

    expect(f32Wgsl).toBe(LANGMUIR_FOAM_SHADER_WGSL);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      expect(src).toContain('cylinderCamRelPos');
      expect(src).toContain('@interpolate(flat) phases03: vec4<f32>');
      expect(src).toContain('foamLit: lfvec4');
      expect(src).toContain('specLit: lfvec4');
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

  it('enforces arid/calm/depth gating, warm 0-probe cache, 360-deg concentric symmetry, wrap-safe seam, and O’Neill Option B glass exclusion (even 6 & odd 3 bands)', () => {
    const base = makeOceanRing();

    for (const gen of ['salt-flats-v1', 'desert-dunes-v1', 'mesa-buttes-v1']) {
      expect(isLangmuirFoamAridBiome({ ...base, generator: gen })).toBe(true);
      expect(langmuirFoamSkipReason({ ...base, generator: gen }, 10, 180, true)).toBe('arid-biome');
    }
    expect(isLangmuirFoamAridBiome(base)).toBe(false);
    expect(isLangmuirFoamAridBiome({ ...base, generator: 'alpine-fjord-v1' })).toBe(false);
    expect(isLangmuirFoamAridBiome({ ...base, generator: 'coral-atoll-v1' })).toBe(false);

    expect(langmuirFoamSkipReason(base, 10, 180, false)).toBe('disabled');
    expect(langmuirFoamSkipReason({ ...base, condition: 'wrecked' }, 10, 180, true)).toBe(
      'wrecked',
    );
    expect(
      langmuirFoamSkipReason(
        { ...base, atmosphere: { ...base.atmosphere, density: 0.02 } },
        10,
        180,
        true,
      ),
    ).toBe('vacuum');
    expect(langmuirFoamSkipReason(base, LANGMUIR_FOAM_MIN_WIND_MPS - 0.5, 180, true)).toBe(
      'calm-wind',
    );
    expect(langmuirFoamSkipReason(base, 10, LANGMUIR_FOAM_MAX_ALT_M + 1, true)).toBe(
      'high-altitude',
    );
    expect(langmuirFoamSkipReason(base, 10, 180, true)).toBe('ok');

    const wind = { dirS: 1, dirU: 0, speedMps: 0 };
    resolveLangmuirWindInto(wind, base, 0);
    expect(Math.hypot(wind.dirS, wind.dirU)).toBeCloseTo(1, 5);
    expect(wind.speedMps).toBeGreaterThanOrEqual(LANGMUIR_FOAM_MIN_WIND_MPS);

    const out = new Float32Array(LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS);
    const cache = new LangmuirFoamCellCache();
    const openOcean: LangmuirFoamHeightSampler = () => -24;

    const coldRes = packLangmuirFoamInto(out, cache, base, 1200, 0, 180, wind, openOcean, true);
    expect(coldRes.skipReason).toBe('ok');
    expect(coldRes.visibleCount).toBeGreaterThan(24);
    expect(coldRes.cacheHit).toBe(false);
    expect(coldRes.probesThisFrame).toBeGreaterThan(0);
    const coldVisibleCount = coldRes.visibleCount;

    // Warm-frame 0-probe cache hit + concentric 4-quadrant symmetry around camera + preallocated result reuse!
    const warmRes = packLangmuirFoamInto(out, cache, base, 1203, 2, 180, wind, openOcean, true);
    expect(warmRes).toBe(coldRes);
    expect(warmRes.skipReason).toBe('ok');
    expect(warmRes.cacheHit).toBe(true);
    expect(warmRes.probesThisFrame).toBe(0);
    expect(warmRes.visibleCount).toBe(coldVisibleCount);

    let qPP = 0;
    let qPN = 0;
    let qNP = 0;
    let qNN = 0;
    for (let i = 0; i < warmRes.visibleCount; i++) {
      const idx = i * LANGMUIR_FOAM_INSTANCE_FLOATS;
      const dS = out[idx + 0] ?? 0;
      const dU = out[idx + 1] ?? 0;
      const baseZ = out[idx + 2] ?? 0;
      expect(baseZ).toBeGreaterThanOrEqual(0.08);
      expect(baseZ).toBeLessThanOrEqual(0.22);
      if (dS >= 0 && dU >= 0) qPP++;
      else if (dS >= 0 && dU < 0) qPN++;
      else if (dS < 0 && dU >= 0) qNP++;
      else qNN++;
    }
    expect(qPP).toBeGreaterThan(0);
    expect(qPN).toBeGreaterThan(0);
    expect(qNP).toBeGreaterThan(0);
    expect(qNN).toBeGreaterThan(0);

    // Rejects dry land (+4 m) & shallow shoreline surf (-1.5 m).
    for (const hVal of [4.0, -1.5]) {
      const badCache = new LangmuirFoamCellCache();
      const res = packLangmuirFoamInto(out, badCache, base, 1200, 0, 180, wind, () => hVal, true);
      expect(res.skipReason).toBe('no-open-water');
      expect(res.visibleCount).toBe(0);
    }

    // Wrap-safe seam continuity across s = 0 / circumferenceM.
    expect(wrapDeltaS(12, base.circumferenceM - 12, base.circumferenceM)).toBeCloseTo(24, 6);
    expect(wrapDeltaS(base.circumferenceM - 12, 12, base.circumferenceM)).toBeCloseTo(-24, 6);
    const seamCache = new LangmuirFoamCellCache();
    const seamRes = packLangmuirFoamInto(
      out,
      seamCache,
      base,
      base.circumferenceM - 20,
      0,
      180,
      wind,
      openOcean,
      true,
    );
    expect(seamRes.skipReason).toBe('ok');
    expect(seamRes.visibleCount).toBeGreaterThan(24);

    // O'Neill Option B glass window-strip exclusion for BOTH even (6) and odd (3) bands,
    // ensuring recessed -8 m structural glass NEVER receives open-ocean foam!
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
      expect(isLangmuirFoamInOneillWindow(cyl, cyl.circumferenceM * 0.25, 0)).toBe(true);

      const boundaryS = cyl.circumferenceM / 6;
      expect(isLangmuirFoamInOneillWindow(cyl, boundaryS - 20, 48)).toBe(true);

      const cylCache = new LangmuirFoamCellCache();
      const cylOut = new Float32Array(LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS);
      const camS = cyl.circumferenceM * 0.08;
      // Recessed -8 m structural glass depth everywhere: land strip still gets ocean foam,
      // window strips strictly excluded!
      const cylRes = packLangmuirFoamInto(
        cylOut,
        cylCache,
        cyl,
        camS,
        0,
        180,
        wind,
        () => -8,
        true,
        {
          gridRadius: 12,
        },
      );
      expect(cylRes.skipReason).toBe('ok');
      expect(cylRes.visibleCount).toBeGreaterThan(0);
      for (const a of cylCache.anchors) {
        expect(isLangmuirFoamInOneillWindow(cyl, a.absS, Math.max(a.halfLenM, a.halfWidthM))).toBe(
          false,
        );
      }
    }
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA viewport, falls back to depthReadOnly standalone, enforces all 0-draw skips, freezes under reducedMotion, guards stale init, and stays fast', async () => {
    const openOcean: LangmuirFoamHeightSampler = () => -24;
    const ring = makeOceanRing();
    const pass = createLangmuirFoamPass({ heightSampler: openOcean });
    const gpu = makeMockGpu(true);

    // Uninitialized -> 0 draws, 0 writeBuffer.
    pass.encode(makeFrameCtx(gpu.encoder, ring));
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(gpu.counts.drawCount).toBe(0);
    expect(gpu.counts.writeBufferCount).toBe(0);

    await pass.init(gpu.device, ring);
    expect(pass.getStats().usedF16).toBe(true);
    expect(gpu.counts.bglEntries[0]?.[1]?.visibility).toBe(0x1);

    // Standalone encoder lacking beginRenderPass guards cleanly without throwing.
    gpu.resetCounts();
    pass.encode(makeFrameCtx({} as GPUCommandEncoder, ring));
    expect(gpu.counts.drawCount).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');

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
    expect(pass.getStats().visibleCount).toBeLessThanOrEqual(LANGMUIR_FOAM_MAX_INSTANCES);
    expect(gpu.counts.drawCount).toBe(1);
    expect(gpu.counts.lastDrawVerts).toBe(LANGMUIR_FOAM_VERTS_PER_INSTANCE);
    expect(gpu.counts.lastViewport).toEqual([0, 0, 960, 540, 0, 1]);
    expect(gpu.counts.beginRenderPassCount).toBe(0);

    // 2. Warm frame -> 0 probes & low quality caps <= 48.
    gpu.resetCounts();
    pass.encode(makeFrameCtx(gpu.encoder, ring, { shared, quality: 'low' }));
    expect(pass.getStats().cacheHit).toBe(true);
    expect(pass.getStats().probesThisFrame).toBe(0);
    expect(pass.getStats().visibleCount).toBeLessThanOrEqual(LANGMUIR_FOAM_LOW_INSTANCES);

    // 3. Standalone depthReadOnly: true fallback with HiFi-TAA dynres viewport when sharedColorPass is absent.
    gpu.resetCounts();
    pass.encode(
      makeFrameCtx(gpu.encoder, ring, {
        targets: { internalWidth: 640, internalHeight: 360 } as HifiFrameContext['targets'],
      }),
    );
    expect(pass.getStats().lastCoalesced).toBe(false);
    expect(gpu.counts.beginRenderPassCount).toBe(1);
    expect(gpu.counts.lastViewport).toEqual([0, 0, 640, 360, 0, 1]);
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
        label: 'arid-biome',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, makeOceanRing({ generator: 'salt-flats-v1' }), { shared }),
          );
        },
        expected: 'arid-biome',
      },
      {
        label: 'vacuum',
        fn: () => {
          pass.encode(
            makeFrameCtx(
              gpu.encoder,
              makeOceanRing({ atmosphere: { ...ring.atmosphere, density: 0.01 } }),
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
            makeFrameCtx(gpu.encoder, makeOceanRing({ condition: 'wrecked' }), { shared }),
          );
        },
        expected: 'wrecked',
      },
      {
        label: 'calm-wind',
        fn: () => {
          pass.setDebugOverride({ windSpeedMps: 1.5 });
          pass.encode(makeFrameCtx(gpu.encoder, ring, { shared }));
          pass.setDebugOverride({ windSpeedMps: null });
        },
        expected: 'calm-wind',
      },
      {
        label: 'high-altitude',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, ring, {
              shared,
              viewOverrides: { h: LANGMUIR_FOAM_MAX_ALT_M + 40 },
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
        label: 'no-open-water',
        fn: () => {
          pass.setHeightSampler(() => 18);
          pass.encode(makeFrameCtx(gpu.encoder, ring, { shared }));
          pass.setHeightSampler(openOcean);
        },
        expected: 'no-open-water',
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
    const initPromise = pass.init(slowDevice, ring);
    pass.destroy();
    resolveSlow();
    await initPromise;
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(gpu.counts.destroyedBuffers).toBeGreaterThanOrEqual(2);

    // 7. Rule-9 warm CPU pack micro-benchmark (real budget < 0.20 ms/frame; 10x CI cap = 2.0 ms).
    const benchOut = new Float32Array(LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS);
    const benchCache = new LangmuirFoamCellCache();
    const wind = { dirS: 0.96, dirU: 0.28, speedMps: 10.5 };
    packLangmuirFoamInto(benchOut, benchCache, ring, 1200, 0, 180, wind, openOcean, true);
    let step = 0;
    const timing = await measureBudget(
      () => {
        packLangmuirFoamInto(
          benchOut,
          benchCache,
          ring,
          1200 + (step++ % 5) * 0.2,
          0,
          180,
          wind,
          openOcean,
          true,
          { cellSizeM: LANGMUIR_FOAM_CELL_SIZE_M },
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.log(
      `[langmuir-foam] warm CPU packLangmuirFoamInto = ${timing.normalisedMs.toFixed(4)} ms/frame (budget 0.20 ms)`,
    );
    expect(timing.normalisedMs).toBeLessThan(2.0);
  });
});
