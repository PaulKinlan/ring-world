import { emptyViewState, floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import {
  buildTractorBeamsShaderWgsl,
  createTractorBeamsPass,
  flag,
  TRACTOR_BEAMS_PASS_ORDER,
  TRACTOR_BEAMS_SHADER_WGSL,
} from './pass.ts';
import {
  isTractorBeamInOneillWindow,
  type PackTractorBeamsResult,
  packTractorBeamsInto,
  TRACTOR_BEAMS_CELL_M,
  TRACTOR_BEAMS_INSTANCE_FLOATS,
  TRACTOR_BEAMS_MAX_COUNT,
  TRACTOR_BEAMS_VERTS_PER_INSTANCE,
  TractorBeamsCellCache,
  tractorBeamsSkipReason,
} from './placement.ts';

describe('TractorBeamsPass (Node unit, ?flags=tractor-beams)', () => {
  it('auto-discovers behind ?flags=tractor-beams at unused order 411 (PASS_ORDER.clouds + 101)', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'tractor-beams');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(TRACTOR_BEAMS_PASS_ORDER).toBe(PASS_ORDER.clouds + 101);
    expect(TRACTOR_BEAMS_PASS_ORDER).toBe(411);
    expect(TRACTOR_BEAMS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(TRACTOR_BEAMS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'tractor-beams')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'tractor-beams')).toBe(true);
  });

  it('fast-skips inactive, wrecked, subterranean, and submerged ocean cells', () => {
    const ring = debugRing();
    expect(tractorBeamsSkipReason(ring, false, 60)).toBe('inactive');
    expect(tractorBeamsSkipReason(null, true, 60)).toBe('inactive');
    expect(tractorBeamsSkipReason({ ...ring, condition: 'wrecked' }, true, 60)).toBe('wrecked');
    expect(tractorBeamsSkipReason(ring, true, -20)).toBe('underground');
    expect(tractorBeamsSkipReason(ring, true, 60)).toBe('ok');

    const out = new Float32Array(TRACTOR_BEAMS_MAX_COUNT * TRACTOR_BEAMS_INSTANCE_FLOATS);
    const cache = new TractorBeamsCellCache();
    const res: PackTractorBeamsResult = { count: 0, cacheHit: false, probes: 0 };
    expect(
      packTractorBeamsInto(ring, emptyViewState(), () => -15, cache, out, res, {
        spawnChance: 0.95,
      }),
    ).toBe(0);
  });

  it('packs deterministic wrap-safe beams across s = 0 / C with 0-probe warm hits and full PRNG spread', async () => {
    const ring = { ...debugRing(), seed: 369421n };
    const out = new Float32Array(TRACTOR_BEAMS_MAX_COUNT * TRACTOR_BEAMS_INSTANCE_FLOATS);
    const cache = new TractorBeamsCellCache();
    const res: PackTractorBeamsResult = { count: 0, cacheHit: false, probes: 0 };
    const dryLand = () => 18.0;

    const viewSeam = { ...emptyViewState(), ts0: 0, s: ring.circumferenceM - 15, u: 0, h: 90 };
    const nCold = packTractorBeamsInto(ring, viewSeam, dryLand, cache, out, res, {
      spawnChance: 0.92,
    });
    expect(nCold).toBeGreaterThanOrEqual(16);
    expect(res.cacheHit).toBe(false);
    expect(res.probes).toBeGreaterThan(0);

    let minPhase = Number.POSITIVE_INFINITY;
    let maxPhase = Number.NEGATIVE_INFINITY;
    let minMode = Number.POSITIVE_INFINITY;
    let maxMode = Number.NEGATIVE_INFINITY;
    let minJitterUFrac = Number.POSITIVE_INFINITY;
    let maxJitterUFrac = Number.NEGATIVE_INFINITY;
    let minHeight = Number.POSITIVE_INFINITY;
    let maxHeight = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < nCold; i++) {
      const o = i * TRACTOR_BEAMS_INSTANCE_FLOATS;
      const du = out[o + 1] ?? 0;
      const beamH = out[o + 3] ?? 0;
      const phase01 = out[o + 5] ?? 0;
      const modeMix = out[o + 7] ?? 0;
      const uFrac = floorMod(du, TRACTOR_BEAMS_CELL_M) / TRACTOR_BEAMS_CELL_M;

      minJitterUFrac = Math.min(minJitterUFrac, uFrac);
      maxJitterUFrac = Math.max(maxJitterUFrac, uFrac);
      minHeight = Math.min(minHeight, beamH);
      maxHeight = Math.max(maxHeight, beamH);
      minPhase = Math.min(minPhase, phase01);
      maxPhase = Math.max(maxPhase, phase01);
      minMode = Math.min(minMode, modeMix);
      maxMode = Math.max(maxMode, modeMix);
    }

    expect(maxJitterUFrac - minJitterUFrac).toBeGreaterThan(0.5);
    expect(minHeight).toBeLessThan(165);
    expect(maxHeight).toBeGreaterThan(235);
    expect(minPhase).toBeLessThan(0.15);
    expect(maxPhase).toBeGreaterThan(0.85);
    expect(minMode).toBeLessThan(0.15);
    expect(maxMode).toBeGreaterThan(0.85);

    // Warm frame in same cell hits cache cleanly with 0 probes.
    const viewWarm = { ...viewSeam, s: ring.circumferenceM - 10 };
    const nWarm = packTractorBeamsInto(ring, viewWarm, dryLand, cache, out, res, {
      spawnChance: 0.92,
    });
    expect(nWarm).toBeGreaterThan(0);
    expect(res.cacheHit).toBe(true);
    expect(res.probes).toBe(0);

    const m = await measureBudget(
      () => packTractorBeamsInto(ring, viewWarm, dryLand, cache, out, res, { spawnChance: 0.92 }),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    console.info(
      `[tractor-beams/node] packTractorBeamsInto warm: normalised=${m.normalisedMs.toFixed(4)}ms rawMedian=${m.ms.toFixed(4)}ms factor=${m.runnerFactor.toFixed(2)}`,
    );
    expect(m.normalisedMs).toBeLessThan(10);
  });

  it('strictly excludes O’Neill Option B glass window strips across all circumference sectors (windowBandPairCount)', () => {
    const base = debugRing();
    const oneillOptionB: RingSpec = {
      ...base,
      seed: 369881n,
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };
    expect(windowBandPairCount(oneillOptionB)).toBe(3);

    const out = new Float32Array(TRACTOR_BEAMS_MAX_COUNT * TRACTOR_BEAMS_INSTANCE_FLOATS);
    const cache = new TractorBeamsCellCache();
    const res: PackTractorBeamsResult = { count: 0, cacheHit: false, probes: 0 };
    let totalChecked = 0;

    for (let k = 0; k < 12; k++) {
      const camS = (k / 12) * oneillOptionB.circumferenceM;
      const view = { ...emptyViewState(), ts0: 0, s: camS, u: 0, h: 120 };
      const count = packTractorBeamsInto(oneillOptionB, view, () => 22, cache, out, res, {
        spawnChance: 0.95,
      });
      for (let i = 0; i < count; i++) {
        const o = i * TRACTOR_BEAMS_INSTANCE_FLOATS;
        const ds = out[o] ?? 0;
        const padR = out[o + 4] ?? 0;
        const absPadS = floorMod(camS + ds, oneillOptionB.circumferenceM);
        expect(isOneillWindowStrip(oneillOptionB, absPadS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(isTractorBeamInOneillWindow(oneillOptionB, absPadS, padR)).toBe(false);
        totalChecked++;
      }
    }
    expect(totalChecked).toBeGreaterThan(20);
    expect(
      isTractorBeamInOneillWindow(oneillOptionB, oneillOptionB.circumferenceM * (1.5 / 6)),
    ).toBe(true);
  });

  it('builds clean f16 & f32 WGSL (trig strictly in VS, 0 pow/dpdx/fwidth), coalesces HiFi-TAA viewport, and cancels mid-init destroy', async () => {
    for (const code of [TRACTOR_BEAMS_SHADER_WGSL, buildTractorBeamsShaderWgsl(true)]) {
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      expect(code).not.toContain('workgroupBarrier');
    }
    expect(TRACTOR_BEAMS_SHADER_WGSL).not.toContain('enable f16;');
    expect(buildTractorBeamsShaderWgsl(true)).toContain('enable f16;');

    const fsIndex = TRACTOR_BEAMS_SHADER_WGSL.indexOf('fn fs(');
    expect(fsIndex).toBeGreaterThan(0);
    const fsBody = TRACTOR_BEAMS_SHADER_WGSL.slice(fsIndex);
    expect(fsBody).not.toMatch(/\b(sin|cos|tan|pow|dpdx|dpdy|fwidth)\s*\(/);

    const pass = createTractorBeamsPass({ groundSampler: () => 22 });
    const ring = { ...debugRing(), seed: 369421n };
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
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 90, timeS: 10 },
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
    expect(draws).toEqual([[TRACTOR_BEAMS_VERTS_PER_INSTANCE, pass.stats.visibleCount, 0, 0]]);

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
    pass.encode({} as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(pass.stats.drawCalls).toBe(0);
  });
});
