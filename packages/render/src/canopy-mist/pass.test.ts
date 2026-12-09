import { emptyViewState, floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import {
  buildCanopyMistShaderWgsl,
  CANOPY_MIST_PASS_ORDER,
  CANOPY_MIST_SHADER_WGSL,
  createCanopyMistPass,
  flag,
} from './pass.ts';
import {
  CANOPY_MIST_INSTANCE_FLOATS,
  CANOPY_MIST_MAX_ELEV_M,
  CANOPY_MIST_MAX_WISPS,
  CanopyMistCellCache,
  canopyMistSkipReason,
  computeCanopyCeilingM,
  isCanopyMistInOneillWindow,
  type PackCanopyMistResult,
  packCanopyMistInto,
} from './placement.ts';

describe('CanopyMistPass (Node unit, ?flags=canopy-mist)', () => {
  it('auto-discovers behind ?flags=canopy-mist at unused order 318 (PASS_ORDER.clouds + 8)', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'canopy-mist');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(CANOPY_MIST_PASS_ORDER).toBe(PASS_ORDER.clouds + 8);
    expect(CANOPY_MIST_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(CANOPY_MIST_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'canopy-mist')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'canopy-mist')).toBe(true);
  });

  it('fast-skips vacuum, wrecked, high-altitude, inactive, ocean, and high-snow terrain', () => {
    const ring = debugRing();
    expect(canopyMistSkipReason(ring, 120, false)).toBe('inactive');
    expect(canopyMistSkipReason(null, 120, true)).toBe('inactive');
    expect(
      canopyMistSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } }, 120),
    ).toBe('vacuum');
    expect(
      canopyMistSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.02 } }, 120),
    ).toBe('vacuum');
    expect(canopyMistSkipReason({ ...ring, condition: 'wrecked' }, 120)).toBe('wrecked');
    expect(canopyMistSkipReason(ring, 1401, true)).toBe('high-altitude');
    expect(canopyMistSkipReason(ring, 1400, true)).toBe('ok');

    const out = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const cache = new CanopyMistCellCache();
    const res: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };
    const view = { ...emptyViewState(), h: 160 };

    // Ocean (0 m), coastal beach (8 m), and high alpine snow (600 m) all produce 0 wisps.
    expect(packCanopyMistInto(ring, view, () => 0, cache, out, res)).toBe(0);
    expect(packCanopyMistInto(ring, view, () => 8, cache, out, res)).toBe(0);
    expect(packCanopyMistInto(ring, view, () => 600, cache, out, res)).toBe(0);
    expect(computeCanopyCeilingM(ring)).toBeLessThanOrEqual(CANOPY_MIST_MAX_ELEV_M);
  });

  it('packs deterministic wrap-safe woodland wisps across s = 0 / C with 0-probe warm cache hits within CPU budget', async () => {
    const ring = { ...debugRing(), seed: 318707n };
    const outA = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const outB = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const cache = new CanopyMistCellCache();
    const res: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };
    const forestValley = () => 85.0;

    const viewSeam = { ...emptyViewState(), ts0: 0, s: ring.circumferenceM - 40, u: 0, h: 180 };
    const nCold = packCanopyMistInto(ring, viewSeam, forestValley, cache, outA, res);
    expect(nCold).toBeGreaterThan(12);
    expect(nCold).toBeLessThanOrEqual(CANOPY_MIST_MAX_WISPS);
    expect(res.cacheHit).toBe(false);
    expect(res.probes).toBeGreaterThan(0);

    // Warm frame in same 144 m cell hits cache with exact 0 height probes!
    const viewWarm = { ...viewSeam, s: ring.circumferenceM - 25 };
    const nWarm = packCanopyMistInto(ring, viewWarm, forestValley, cache, outB, res);
    expect(nWarm).toBe(nCold);
    expect(res.cacheHit).toBe(true);
    expect(res.probes).toBe(0);

    let minJitterUFrac = 1;
    let maxJitterUFrac = 0;
    let minRiseH = 1e9;
    let maxRiseH = -1e9;
    let minBaseAlt = 1e9;
    let maxBaseAlt = -1e9;
    let minDensity = 1e9;
    let maxDensity = -1e9;
    let minPhase01 = 1;
    let maxPhase01 = 0;
    let minCurlFreq = 1e9;
    let maxCurlFreq = -1e9;

    for (let i = 0; i < nCold; i++) {
      const o = i * CANOPY_MIST_INSTANCE_FLOATS;
      const relU = outA[o + 1] ?? 0;
      const jUFrac = (((relU % 144) + 144) % 144) / 144;
      minJitterUFrac = Math.min(minJitterUFrac, jUFrac);
      maxJitterUFrac = Math.max(maxJitterUFrac, jUFrac);
      const baseAltM = outA[o + 2] ?? 0;
      const riseHeightM = outA[o + 3] ?? 0;
      const density = outA[o + 7] ?? 0;
      const phase01 = outA[o + 8] ?? 0;
      const curlFreq = outA[o + 9] ?? 0;
      minBaseAlt = Math.min(minBaseAlt, baseAltM);
      maxBaseAlt = Math.max(maxBaseAlt, baseAltM);
      minRiseH = Math.min(minRiseH, riseHeightM);
      maxRiseH = Math.max(maxRiseH, riseHeightM);
      minDensity = Math.min(minDensity, density);
      maxDensity = Math.max(maxDensity, density);
      minPhase01 = Math.min(minPhase01, phase01);
      maxPhase01 = Math.max(maxPhase01, phase01);
      minCurlFreq = Math.min(minCurlFreq, curlFreq);
      maxCurlFreq = Math.max(maxCurlFreq, curlFreq);
      expect(baseAltM).toBeGreaterThanOrEqual(85 + 6);
      expect(baseAltM).toBeLessThanOrEqual(85 + 20);
      expect(riseHeightM).toBeGreaterThanOrEqual(16);
      expect(riseHeightM).toBeLessThanOrEqual(38);
    }
    // Verify full 24-bit PRNG spread (prevents 256x >>> 16 collapse to 1/256th range).
    expect(maxJitterUFrac - minJitterUFrac).toBeGreaterThan(0.4);
    expect(maxBaseAlt - minBaseAlt).toBeGreaterThan(8.0);
    expect(maxRiseH - minRiseH).toBeGreaterThan(14.0);
    expect(maxDensity - minDensity).toBeGreaterThan(0.25);
    expect(maxPhase01 - minPhase01).toBeGreaterThan(0.6);
    expect(maxCurlFreq - minCurlFreq).toBeGreaterThan(1.3);

    // Warm-frame pack CPU budget < 0.05 ms real (Rule-9 10x shared-CI cap = 0.5 ms).
    const m = await measureBudget(
      () => packCanopyMistInto(ring, viewWarm, forestValley, cache, outB, res),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    console.log(
      `[canopy-mist] CPU warm pack: ms=${m.ms.toFixed(4)} normalised=${m.normalisedMs.toFixed(4)} (factor=${m.runnerFactor.toFixed(2)})`,
    );
    expect(m.normalisedMs).toBeLessThan(0.5);
  });

  it('strictly excludes O’Neill Option B glass window strips across all 12 circumference sectors', () => {
    const base = debugRing();
    const oneillOptionB: RingSpec = {
      ...base,
      seed: 318229n,
      ends: 'caps',
      bands: 3,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };

    const out = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const cache = new CanopyMistCellCache();
    const res: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };
    const forestValley = () => 85.0;
    let totalChecked = 0;

    for (let k = 0; k < 12; k++) {
      const camS = (k / 12) * oneillOptionB.circumferenceM;
      const view = { ...emptyViewState(), ts0: 0, s: camS, u: 0, h: 180 };
      const count = packCanopyMistInto(oneillOptionB, view, forestValley, cache, out, res, {
        spawnChance: 0.9,
      });
      for (let i = 0; i < count; i++) {
        const o = i * CANOPY_MIST_INSTANCE_FLOATS;
        const ds = out[o] ?? 0;
        const halfW = out[o + 4] ?? 0;
        const driftS = out[o + 5] ?? 0;
        const worldAbsS = floorMod(camS + ds, oneillOptionB.circumferenceM);
        const tipAbsS = floorMod(worldAbsS + driftS, oneillOptionB.circumferenceM);
        expect(isOneillWindowStrip(oneillOptionB, worldAbsS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(isOneillWindowStrip(oneillOptionB, tipAbsS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(isCanopyMistInOneillWindow(oneillOptionB, worldAbsS, halfW)).toBe(false);
        totalChecked++;
      }
    }
    expect(totalChecked).toBeGreaterThan(25);
    expect(
      isCanopyMistInOneillWindow(oneillOptionB, oneillOptionB.circumferenceM * (1.5 / 6)),
    ).toBe(true);
  });

  it('builds f16 & f32 WGSL without pow(), coalesces with HiFi-TAA internalWidth/internalHeight viewport, and guards mid-init destroy', async () => {
    expect(CANOPY_MIST_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(CANOPY_MIST_SHADER_WGSL).toContain('hgCanopyScatter(');
    expect(CANOPY_MIST_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(CANOPY_MIST_SHADER_WGSL).not.toContain('enable f16;');

    const f16Wgsl = buildCanopyMistShaderWgsl(true);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('vec4<f16>');
    expect(f16Wgsl).not.toMatch(/\bpow\s*\(/);

    const pass = createCanopyMistPass({ heightSampler: () => 85.0 });
    const ring = { ...debugRing(), seed: 318707n };
    const viewports: number[][] = [];
    const scissors: number[][] = [];
    const draws: number[][] = [];

    const fakeDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    await pass.init(fakeDevice, ring);
    expect(pass.stats.usedF16).toBe(true);

    pass.encode({
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 180, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {} as GPUCommandEncoder,
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: {
        hasDepth: true,
        encoder: {
          setViewport: (...args: number[]) => viewports.push(args),
          setScissorRect: (...args: number[]) => scissors.push(args),
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: (...args: number[]) => draws.push(args),
        },
      },
    } as never);

    expect(pass.stats.lastSkipReason).toBe('ok');
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.visibleCount).toBeGreaterThan(0);
    expect(viewports).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 640, 360]]);
    expect(draws).toEqual([[6, pass.stats.visibleCount, 0, 0]]);

    // Mid-init destroy cancels cleanly without leaking buffers.
    let resolvePipe: () => void = () => {};
    let destroyedBufs = 0;
    const slowDevice = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolvePipe = () => resolve({});
        }),
      createBuffer: () => ({
        destroy: () => {
          destroyedBufs++;
        },
      }),
    } as unknown as GPUDevice;

    const pInit = pass.init(slowDevice, ring);
    pass.destroy();
    resolvePipe();
    await pInit;
    expect(destroyedBufs).toBe(2);
    // WGSL optimization invariants: zero discard, hoisted fast minimax sine, pure-f32 fallback preserved.
    expect(CANOPY_MIST_SHADER_WGSL).toContain('cmFastSinV2(');
    expect(CANOPY_MIST_SHADER_WGSL).not.toContain('discard;');
    expect(f16Wgsl).toContain('cmFastSinV2(');
    expect(f16Wgsl).not.toContain('discard;');

    pass.encode({} as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(pass.stats.drawCalls).toBe(0);
  });

  it('applies 5-arg standalone viewport (640x360 internal + fallback on invalid dims) and guards missing targets', async () => {
    const pass = createCanopyMistPass({ heightSampler: () => 85.0 });
    const ring = { ...debugRing(), seed: 318707n };
    const viewports: number[][] = [];
    const scissors: number[][] = [];
    const draws: number[][] = [];
    let beginPassCalls = 0;
    let ends = 0;

    const fakeDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    await pass.init(fakeDevice, ring);

    const makeStandaloneCtx = (internalWidth?: number, internalHeight?: number) => ({
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 180, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      targets:
        internalWidth !== undefined || internalHeight !== undefined
          ? { internalWidth, internalHeight }
          : undefined,
      encoder: {
        beginRenderPass: () => {
          beginPassCalls++;
          return {
            setViewport: (...args: number[]) => viewports.push(args),
            setScissorRect: (...args: number[]) => scissors.push(args),
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: (...args: number[]) => draws.push(args),
            end: () => {
              ends++;
            },
          };
        },
      },
    });

    // Standalone 640x360 HiFi-TAA internal size overrides 1280x720 output dimensions.
    pass.encode(makeStandaloneCtx(640, 360) as never);
    expect(pass.stats.lastSkipReason).toBe('ok');
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(beginPassCalls).toBe(1);
    expect(ends).toBe(1);
    expect(viewports).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 640, 360]]);
    expect(draws.length).toBe(1);

    // Invalid internal dims fall back safely to ctx.width/ctx.height (1280x720).
    viewports.length = 0;
    scissors.length = 0;
    pass.encode(makeStandaloneCtx(-4, Number.NaN) as never);
    expect(viewports).toEqual([[0, 0, 1280, 720, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 1280, 720]]);

    // Missing frameUniforms / colorView / depthView / beginRenderPass fast-skips cleanly.
    const valid = makeStandaloneCtx(640, 360);
    pass.encode({ ...valid, frameUniforms: undefined } as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(pass.stats.drawCalls).toBe(0);
    pass.encode({ ...valid, colorView: undefined } as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    pass.encode({ ...valid, depthView: undefined } as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    pass.encode({ ...valid, encoder: {} } as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');

    pass.destroy();
  });
});
