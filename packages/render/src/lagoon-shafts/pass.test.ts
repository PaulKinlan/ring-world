import { emptyViewState, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext, SharedColorPass } from '../frame/hifi-hooks.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import defaultFactory, {
  buildLagoonShaftsShaderWgsl,
  createLagoonShaftsPass,
  flag,
  LAGOON_SHAFTS_PASS_ORDER,
  LAGOON_SHAFTS_SHADER_F16_WGSL,
  LAGOON_SHAFTS_SHADER_WGSL,
  LagoonShaftsPass,
} from './pass.ts';
import {
  isLagoonShaftInOneillWindow,
  LAGOON_SHAFTS_CELL_SIZE_M,
  LAGOON_SHAFTS_FLAG,
  LAGOON_SHAFTS_INSTANCE_FLOATS,
  LAGOON_SHAFTS_LOW_INSTANCES,
  LAGOON_SHAFTS_MAX_ALT_M,
  LAGOON_SHAFTS_MAX_INSTANCES,
  LAGOON_SHAFTS_MIN_SUN_ELEV_RAD,
  LAGOON_SHAFTS_VERTS_PER_INSTANCE,
  LagoonShaftsCellCache,
  type LagoonShaftsHeightSampler,
  lagoonShaftsBiomeMode,
  lagoonShaftsOneillBandPairCount,
  lagoonShaftsSkipReason,
  packLagoonShaftsInto,
  wrapDeltaS,
  wrapLagoonShaftsAbsS,
} from './placement.ts';

function makeAtollRing(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    ...debugRing(),
    seed: 506321n,
    generator: 'coral-atoll-v1',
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
    h: 14,
    yaw: 0.1,
    pitch: -0.25,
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

describe('LagoonShaftsPass (?flags=lagoon-shafts)', () => {
  it('exposes exact metadata, auto-discovery factory, and unused PASS_ORDER.clouds + 11 (321)', () => {
    expect(flag).toBe(LAGOON_SHAFTS_FLAG);
    expect(LAGOON_SHAFTS_FLAG).toBe('lagoon-shafts');
    expect(LAGOON_SHAFTS_PASS_ORDER).toBe(PASS_ORDER.clouds + 11);
    expect(LAGOON_SHAFTS_PASS_ORDER).toBe(321);

    const p = defaultFactory();
    expect(p).toBeInstanceOf(LagoonShaftsPass);
    expect(p.name).toBe('lagoon-shafts');
    expect(p.order).toBe(321);
  });

  it('produces safe f32 and f16 WGSL without pow(), derivatives, or inverted smoothsteps', () => {
    const f32Wgsl = buildLagoonShaftsShaderWgsl(false);
    const f16Wgsl = buildLagoonShaftsShaderWgsl(true);

    expect(f32Wgsl).toBe(LAGOON_SHAFTS_SHADER_WGSL);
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

  it('enforces biome/sun/depth (-16..-1.2 m) gating, warm 0-probe cache, 360-deg concentric symmetry, wrap-safe seam, and O’Neill Option B -8 m glass exclusion (even 6 & odd 3 bands)', () => {
    const base = makeAtollRing();

    for (const gen of [
      'coral-atoll-v1',
      'archipelago-v1',
      'braided-delta-v1',
      'alpine-fjord-v1',
      'glacial-lagoons-v1',
    ]) {
      expect(lagoonShaftsBiomeMode({ ...base, generator: gen })).toBe('lagoon-rich');
    }
    for (const gen of [
      'desert-dunes-v1',
      'salt-flats-v1',
      'mesa-buttes-v1',
      'volcanic-caldera-v1',
      'glacial-icecap-v1',
    ]) {
      expect(lagoonShaftsBiomeMode({ ...base, generator: gen })).toBe('excluded-biome');
      expect(lagoonShaftsSkipReason({ ...base, generator: gen }, 0.6, 0.95, 14, true)).toBe(
        'excluded-biome',
      );
    }
    expect(lagoonShaftsBiomeMode({ ...base, generator: 'ring-v1' })).toBe('standard');

    expect(lagoonShaftsSkipReason(base, 0.6, 0.95, 14, false)).toBe('disabled');
    expect(lagoonShaftsSkipReason({ ...base, condition: 'wrecked' }, 0.6, 0.95, 14, true)).toBe(
      'wrecked',
    );
    expect(
      lagoonShaftsSkipReason(base, LAGOON_SHAFTS_MIN_SUN_ELEV_RAD - 0.02, 0.95, 14, true),
    ).toBe('night');
    expect(lagoonShaftsSkipReason(base, 0.6, 0.05, 14, true)).toBe('night');
    expect(lagoonShaftsSkipReason(base, 0.6, 0.95, LAGOON_SHAFTS_MAX_ALT_M + 1, true)).toBe(
      'high-altitude',
    );
    expect(lagoonShaftsSkipReason(base, 0.6, 0.95, 14, true)).toBe('ok');

    const out = new Float32Array(LAGOON_SHAFTS_MAX_INSTANCES * LAGOON_SHAFTS_INSTANCE_FLOATS);
    const cache = new LagoonShaftsCellCache();
    const clearLagoon: LagoonShaftsHeightSampler = () => -8.5;

    const coldRes = packLagoonShaftsInto(
      out,
      cache,
      base,
      1200,
      0,
      14,
      0.65,
      0.95,
      clearLagoon,
      true,
    );
    expect(coldRes.skipReason).toBe('ok');
    expect(coldRes.visibleCount).toBeGreaterThan(16);
    expect(coldRes.cacheHit).toBe(false);
    expect(coldRes.probesThisFrame).toBeGreaterThan(0);

    // Warm-frame 0-probe cache hit + concentric 4-quadrant symmetry around camera!
    const warmRes = packLagoonShaftsInto(
      out,
      cache,
      base,
      1202,
      1,
      14,
      0.65,
      0.95,
      clearLagoon,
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
      const idx = i * LAGOON_SHAFTS_INSTANCE_FLOATS;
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

    // Rejects dry land (+5 m), ultra-shallow puddle (-0.5 m), and deep open ocean (-30 m).
    for (const hVal of [5.0, -0.5, -30.0]) {
      const badCache = new LagoonShaftsCellCache();
      const res = packLagoonShaftsInto(
        out,
        badCache,
        base,
        1200,
        0,
        14,
        0.65,
        0.95,
        () => hVal,
        true,
      );
      expect(res.skipReason).toBe('no-shallows');
      expect(res.visibleCount).toBe(0);
    }

    // Wrap-safe seam continuity across s = 0 / circumferenceM.
    expect(wrapDeltaS(10, base.circumferenceM - 10, base.circumferenceM)).toBeCloseTo(20, 6);
    expect(wrapDeltaS(base.circumferenceM - 10, 10, base.circumferenceM)).toBeCloseTo(-20, 6);
    const seamCache = new LagoonShaftsCellCache();
    const seamRes = packLagoonShaftsInto(
      out,
      seamCache,
      base,
      base.circumferenceM - 20,
      0,
      14,
      0.65,
      0.95,
      clearLagoon,
      true,
    );
    expect(seamRes.skipReason).toBe('ok');
    expect(seamRes.visibleCount).toBeGreaterThan(16);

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
      expect(isLagoonShaftInOneillWindow(cyl, cyl.circumferenceM * 0.25, 0)).toBe(true);

      const boundaryS = cyl.circumferenceM / 6;
      expect(isLagoonShaftInOneillWindow(cyl, boundaryS - 12, 24)).toBe(true);

      const cylCache = new LagoonShaftsCellCache();
      const cylOut = new Float32Array(LAGOON_SHAFTS_MAX_INSTANCES * LAGOON_SHAFTS_INSTANCE_FLOATS);
      const camS = cyl.circumferenceM * 0.08;
      // Recessed -8 m glass depth everywhere: land strip still gets lagoon shafts,
      // window strips strictly excluded!
      const cylRes = packLagoonShaftsInto(
        cylOut,
        cylCache,
        cyl,
        camS,
        0,
        14,
        0.65,
        0.95,
        () => -8,
        true,
        { gridRadius: 10 },
      );
      expect(cylRes.skipReason).toBe('ok');
      expect(cylRes.visibleCount).toBeGreaterThan(0);
      for (const a of cylCache.anchors) {
        expect(isLagoonShaftInOneillWindow(cyl, a.absS, a.halfWidthM)).toBe(false);
      }
    }
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA viewport, falls back to depthReadOnly standalone, enforces all 0-draw skips, freezes under reducedMotion, guards stale init, and stays fast', async () => {
    const clearLagoon: LagoonShaftsHeightSampler = () => -9.0;
    const ring = makeAtollRing();
    const pass = createLagoonShaftsPass({ heightSampler: clearLagoon });
    pass.setDebugOverride({ sunDir: [0.55, 0.22, 0.78], sunVisible: 0.95, skyLight: 0.9 });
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
    expect(pass.getStats().visibleCount).toBeLessThanOrEqual(LAGOON_SHAFTS_MAX_INSTANCES);
    expect(gpu.counts.drawCount).toBe(1);
    expect(gpu.counts.lastDrawVerts).toBe(LAGOON_SHAFTS_VERTS_PER_INSTANCE);
    expect(gpu.counts.lastViewport).toEqual([0, 0, 960, 540, 0, 1]);
    expect(gpu.counts.beginRenderPassCount).toBe(0);

    // 2. Warm frame -> 0 probes & low quality caps <= 32.
    gpu.resetCounts();
    pass.encode(makeFrameCtx(gpu.encoder, ring, { shared, quality: 'low' }));
    expect(pass.getStats().cacheHit).toBe(true);
    expect(pass.getStats().probesThisFrame).toBe(0);
    expect(pass.getStats().visibleCount).toBeLessThanOrEqual(LAGOON_SHAFTS_LOW_INSTANCES);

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
    expect(uA[2]).toBe(0);
    expect(uB[2]).toBe(0);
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
        label: 'excluded-biome',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, makeAtollRing({ generator: 'desert-dunes-v1' }), { shared }),
          );
        },
        expected: 'excluded-biome',
      },
      {
        label: 'wrecked',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, makeAtollRing({ condition: 'wrecked' }), { shared }),
          );
        },
        expected: 'wrecked',
      },
      {
        label: 'night',
        fn: () => {
          pass.setDebugOverride({ sunDir: [0.9, 0.1, -0.25], sunVisible: 0 });
          pass.encode(makeFrameCtx(gpu.encoder, ring, { shared }));
          pass.setDebugOverride({ sunDir: [0.55, 0.22, 0.78], sunVisible: 0.95 });
        },
        expected: 'night',
      },
      {
        label: 'high-altitude',
        fn: () => {
          pass.encode(
            makeFrameCtx(gpu.encoder, ring, {
              shared,
              viewOverrides: { h: LAGOON_SHAFTS_MAX_ALT_M + 40 },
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
        label: 'no-shallows',
        fn: () => {
          pass.setHeightSampler(() => -40);
          pass.encode(makeFrameCtx(gpu.encoder, ring, { shared }));
          pass.setHeightSampler(clearLagoon);
        },
        expected: 'no-shallows',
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
    const benchOut = new Float32Array(LAGOON_SHAFTS_MAX_INSTANCES * LAGOON_SHAFTS_INSTANCE_FLOATS);
    const benchCache = new LagoonShaftsCellCache();
    packLagoonShaftsInto(benchOut, benchCache, ring, 1200, 0, 14, 0.65, 0.95, clearLagoon, true);
    let step = 0;
    const timing = await measureBudget(
      () => {
        packLagoonShaftsInto(
          benchOut,
          benchCache,
          ring,
          1200 + (step++ % 5) * 0.2,
          0,
          14,
          0.65,
          0.95,
          clearLagoon,
          true,
          { cellSizeM: LAGOON_SHAFTS_CELL_SIZE_M },
        );
      },
      { rounds: 10, warmups: 2, pauseMs: 1 },
    );
    console.log(
      `[lagoon-shafts] warm CPU packLagoonShaftsInto = ${timing.normalisedMs.toFixed(4)} ms/frame (budget 0.20 ms)`,
    );
    expect(timing.normalisedMs).toBeLessThan(2.0);
  });

  it('guards unusable standalone encoder before writeBuffer, narrows binding 1 to vertex stage, and preserves f16/f32 WGSL', async () => {
    const f16Wgsl = buildLagoonShaftsShaderWgsl(true);
    const f32Wgsl = LAGOON_SHAFTS_SHADER_WGSL;
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('@interpolate(flat, either) deepAquaLit: lsvec3');
    expect(f16Wgsl).not.toContain('discard;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias lsvec3 = vec3<f32>;');

    const gpu = makeMockGpu(true);
    const bglEntries: Array<{ binding: number; visibility: number }> = [];
    const spyDevice = {
      ...gpu.device,
      createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
        for (const e of desc.entries) {
          bglEntries.push({ binding: e.binding, visibility: e.visibility });
        }
        return gpu.device.createBindGroupLayout(desc);
      },
    } as unknown as GPUDevice;

    const ring = makeAtollRing();
    const pass = createLagoonShaftsPass({ heightSampler: () => -9.0 });
    await pass.init(spyDevice, ring);
    expect(bglEntries).toEqual([
      { binding: 0, visibility: 0x1 },
      { binding: 1, visibility: 0x1 },
      { binding: 2, visibility: 0x1 },
    ]);

    gpu.resetCounts();
    const badCtx = makeFrameCtx(gpu.encoder, ring);
    badCtx.encoder = {} as unknown as GPUCommandEncoder;
    pass.encode(badCtx);
    expect(pass.getStats().lastSkipReason).toBe('uninitialized');
    expect(gpu.counts.writeBufferCount).toBe(0);
    expect(gpu.counts.drawCount).toBe(0);

    pass.destroy();
  });

  it('hardens Metal 3 WGSL, overflow-safe wrapLagoonShaftsAbsS, O’Neill band guards, f16 fallback, coalesced missing-targets, negative timeS & upload dedup', async () => {
    expect(LAGOON_SHAFTS_SHADER_F16_WGSL).toBe(buildLagoonShaftsShaderWgsl(true));
    for (const src of [LAGOON_SHAFTS_SHADER_WGSL, LAGOON_SHAFTS_SHADER_F16_WGSL]) {
      expect(src).toContain('clampLagoonShaftsHdr');
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).not.toContain('vec4<f32>(0.0, 0.0, 2.0, 1.0)');
      expect(src).not.toMatch(/\bnormalize\s*\(/);
    }

    const C = 20_480;
    const hugeTs0 = 5 * 2 ** 1018;
    const wrappedHuge = wrapLagoonShaftsAbsS(hugeTs0, 321.25, C);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(C);
    expect(Object.is(wrapLagoonShaftsAbsS(0, -0, C), 0)).toBe(true);

    const base = makeAtollRing();
    const cylDefault: RingSpec = {
      ...base,
      ends: 'caps',
      generator: 'oneill-banded-v1',
      bands: undefined,
    };
    expect(lagoonShaftsOneillBandPairCount(cylDefault)).toBe(3);
    expect(lagoonShaftsOneillBandPairCount({ ...cylDefault, bands: 0 })).toBe(0);
    expect(lagoonShaftsOneillBandPairCount({ ...cylDefault, ends: 'rim' })).toBe(0);

    expect(lagoonShaftsBiomeMode({ ...base, generator: '  DESERT-DUNES-V1  ' })).toBe(
      'excluded-biome',
    );
    expect(
      lagoonShaftsSkipReason(
        { ...base, condition: '  WRECKED  ' as unknown as RingSpec['condition'] },
        0.6,
        0.95,
        14,
        true,
      ),
    ).toBe('wrecked');

    const gpu = makeMockGpu(true);
    let attempts = 0;
    const fallbackDevice = {
      ...gpu.device,
      createRenderPipelineAsync: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('simulated f16 compile error');
        return {};
      },
    } as unknown as GPUDevice;

    const pass = createLagoonShaftsPass({ heightSampler: () => -9.0 });
    pass.setDebugOverride({ sunDir: [0.55, 0.22, 0.78], sunVisible: 0.95, skyLight: 0.9 });
    await pass.init(fallbackDevice, base);
    expect(attempts).toBe(2);
    expect(pass.usingF16).toBe(false);
    expect(pass.getStats().usedF16).toBe(false);

    const sharedEnc = gpu.makePassEncoder();
    const roCtx = makeFrameCtx(gpu.encoder, base, {
      timeS: -12.5,
      viewOverrides: { ts0: hugeTs0, s: 1200 },
      shared: { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: true },
    });
    roCtx.colorView = undefined as unknown as GPUTextureView;
    roCtx.depthView = undefined as unknown as GPUTextureView;
    roCtx.encoder = undefined as unknown as GPUCommandEncoder;
    pass.encode(roCtx);
    expect(pass.getStats().lastSkipReason).toBe('ok');
    expect(pass.getStats().lastCoalesced).toBe(true);
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.getLastUniforms()[2]).toBeGreaterThanOrEqual(0);
    expect(pass.getLastUniforms()[2]).toBeLessThan(3600);
    expect(pass.getStats().lastUploadedBytes).toBeGreaterThan(64);

    // Steady frame -> 0 uploaded bytes & 0 queue.writeBuffer calls
    gpu.resetCounts();
    pass.encode(roCtx);
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.getStats().lastUploadedBytes).toBe(0);
    expect(gpu.counts.writeBufferCount).toBe(0);

    // Excluded biomes & wrecked rings fast-skip before any probe or GPU write.
    for (const gen of [
      'desert-dunes-v1',
      'salt-flats-v1',
      'mesa-buttes-v1',
      'volcanic-caldera-v1',
      'glacial-icecap-v1',
    ]) {
      gpu.resetCounts();
      pass.encode(
        makeFrameCtx(gpu.encoder, makeAtollRing({ generator: gen }), {
          shared: { encoder: sharedEnc, hasDepth: true },
        }),
      );
      expect(pass.getStats().lastSkipReason, gen).toBe('excluded-biome');
      expect(pass.getStats().drawCalls, gen).toBe(0);
      expect(gpu.counts.writeBufferCount, gen).toBe(0);
    }

    pass.destroy();
  });
});
