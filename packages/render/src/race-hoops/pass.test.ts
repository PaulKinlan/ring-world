import { emptyViewState, floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import {
  buildRaceHoopsShaderWgsl,
  createRaceHoopsPass,
  flag,
  RACE_HOOPS_PASS_ORDER,
  RACE_HOOPS_SHADER_WGSL,
} from './pass.ts';
import {
  isRaceHoopInOneillWindow,
  type PackRaceHoopsResult,
  packRaceHoopsInto,
  RACE_HOOPS_CELL_M,
  RACE_HOOPS_INSTANCE_FLOATS,
  RACE_HOOPS_MAX_COUNT,
  RACE_HOOPS_VERTS_PER_INSTANCE,
  RaceHoopsCellCache,
  raceHoopsSkipReason,
} from './placement.ts';

describe('RaceHoopsPass (Node unit, ?flags=race-hoops)', () => {
  it('auto-discovers behind ?flags=race-hoops at unused order 412 (PASS_ORDER.clouds + 102)', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'race-hoops');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(RACE_HOOPS_PASS_ORDER).toBe(PASS_ORDER.clouds + 102);
    expect(RACE_HOOPS_PASS_ORDER).toBe(412);
    expect(RACE_HOOPS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(RACE_HOOPS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'race-hoops')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'race-hoops')).toBe(true);
  });

  it('fast-skips inactive, wrecked, and subterranean states cleanly', () => {
    const ring = debugRing();
    expect(raceHoopsSkipReason(ring, false, 120)).toBe('inactive');
    expect(raceHoopsSkipReason(null, true, 120)).toBe('inactive');
    expect(raceHoopsSkipReason({ ...ring, condition: 'wrecked' }, true, 120)).toBe('wrecked');
    expect(raceHoopsSkipReason(ring, true, -20)).toBe('underground');
    expect(raceHoopsSkipReason(ring, true, 120)).toBe('ok');
  });

  it('packs deterministic wrap-safe race hoops across s = 0 / C with 0-probe warm hits and full PRNG spread', async () => {
    const ring = { ...debugRing(), seed: 370911n };
    const out = new Float32Array(RACE_HOOPS_MAX_COUNT * RACE_HOOPS_INSTANCE_FLOATS);
    const cache = new RaceHoopsCellCache();
    const res: PackRaceHoopsResult = { count: 0, cacheHit: false, probes: 0 };
    const flatLand = () => 12.0;

    const viewSeam = { ...emptyViewState(), ts0: 0, s: ring.circumferenceM - 20, u: 0, h: 140 };
    const nCold = packRaceHoopsInto(ring, viewSeam, flatLand, cache, out, res, {
      spawnChance: 0.94,
    });
    expect(nCold).toBeGreaterThanOrEqual(20);
    expect(res.cacheHit).toBe(false);
    expect(res.probes).toBeGreaterThan(0);

    let minPhase = Number.POSITIVE_INFINITY;
    let maxPhase = Number.NEGATIVE_INFINITY;
    let minGateMix = Number.POSITIVE_INFINITY;
    let maxGateMix = Number.NEGATIVE_INFINITY;
    let minJitterUFrac = Number.POSITIVE_INFINITY;
    let maxJitterUFrac = Number.NEGATIVE_INFINITY;
    let minCenterH = Number.POSITIVE_INFINITY;
    let maxCenterH = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < nCold; i++) {
      const o = i * RACE_HOOPS_INSTANCE_FLOATS;
      const du = out[o + 1] ?? 0;
      const centerH = out[o + 2] ?? 0;
      const phase01 = out[o + 5] ?? 0;
      const gateMix = out[o + 7] ?? 0;
      const uFrac = floorMod(du, RACE_HOOPS_CELL_M) / RACE_HOOPS_CELL_M;

      minJitterUFrac = Math.min(minJitterUFrac, uFrac);
      maxJitterUFrac = Math.max(maxJitterUFrac, uFrac);
      minCenterH = Math.min(minCenterH, centerH);
      maxCenterH = Math.max(maxCenterH, centerH);
      minPhase = Math.min(minPhase, phase01);
      maxPhase = Math.max(maxPhase, phase01);
      minGateMix = Math.min(minGateMix, gateMix);
      maxGateMix = Math.max(maxGateMix, gateMix);
    }

    expect(maxJitterUFrac - minJitterUFrac).toBeGreaterThan(0.5);
    expect(minCenterH).toBeLessThan(120);
    expect(maxCenterH).toBeGreaterThan(190);
    expect(minPhase).toBeLessThan(0.15);
    expect(maxPhase).toBeGreaterThan(0.85);
    expect(minGateMix).toBeLessThan(0.15);
    expect(maxGateMix).toBeGreaterThan(0.85);

    const viewWarm = { ...viewSeam, s: ring.circumferenceM - 10 };
    const nWarm = packRaceHoopsInto(ring, viewWarm, flatLand, cache, out, res, {
      spawnChance: 0.94,
    });
    expect(nWarm).toBeGreaterThan(0);
    expect(res.cacheHit).toBe(true);
    expect(res.probes).toBe(0);

    const m = await measureBudget(
      () => packRaceHoopsInto(ring, viewWarm, flatLand, cache, out, res, { spawnChance: 0.94 }),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    console.info(
      `[race-hoops/node] packRaceHoopsInto warm: normalised=${m.normalisedMs.toFixed(4)}ms rawMedian=${m.ms.toFixed(4)}ms factor=${m.runnerFactor.toFixed(2)}`,
    );
    expect(m.normalisedMs).toBeLessThan(10);
  });

  it('strictly excludes O’Neill Option B glass window strips across all sectors (windowBandPairCount)', () => {
    const base = debugRing();
    const oneillOptionB: RingSpec = {
      ...base,
      seed: 370555n,
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };
    expect(windowBandPairCount(oneillOptionB)).toBe(3);

    const out = new Float32Array(RACE_HOOPS_MAX_COUNT * RACE_HOOPS_INSTANCE_FLOATS);
    const cache = new RaceHoopsCellCache();
    const res: PackRaceHoopsResult = { count: 0, cacheHit: false, probes: 0 };
    let totalChecked = 0;

    for (let k = 0; k < 12; k++) {
      const camS = (k / 12) * oneillOptionB.circumferenceM;
      const view = { ...emptyViewState(), ts0: 0, s: camS, u: 0, h: 180 };
      const count = packRaceHoopsInto(oneillOptionB, view, () => 15, cache, out, res, {
        spawnChance: 0.94,
      });
      for (let i = 0; i < count; i++) {
        const o = i * RACE_HOOPS_INSTANCE_FLOATS;
        const ds = out[o] ?? 0;
        const hoopR = out[o + 3] ?? 0;
        const absHoopS = floorMod(camS + ds, oneillOptionB.circumferenceM);
        expect(isOneillWindowStrip(oneillOptionB, absHoopS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(isRaceHoopInOneillWindow(oneillOptionB, absHoopS, hoopR)).toBe(false);
        totalChecked++;
      }
    }
    expect(totalChecked).toBeGreaterThan(20);
    expect(isRaceHoopInOneillWindow(oneillOptionB, oneillOptionB.circumferenceM * (1.5 / 6))).toBe(
      true,
    );
  });

  it('builds clean f16 & f32 WGSL (trig strictly in VS, 0 pow/dpdx/fwidth), coalesces HiFi-TAA viewport, and cancels mid-init destroy', async () => {
    for (const code of [RACE_HOOPS_SHADER_WGSL, buildRaceHoopsShaderWgsl(true)]) {
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      expect(code).not.toContain('workgroupBarrier');
    }
    expect(RACE_HOOPS_SHADER_WGSL).not.toContain('enable f16;');
    expect(buildRaceHoopsShaderWgsl(true)).toContain('enable f16;');

    const fsIndex = RACE_HOOPS_SHADER_WGSL.indexOf('fn fs(');
    expect(fsIndex).toBeGreaterThan(0);
    const fsBody = RACE_HOOPS_SHADER_WGSL.slice(fsIndex);
    expect(fsBody).not.toMatch(/\b(sin|cos|tan|pow|dpdx|dpdy|fwidth)\s*\(/);

    const pass = createRaceHoopsPass({ groundSampler: () => 15 });
    const ring = { ...debugRing(), seed: 370911n };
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
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 140, timeS: 10 },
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
    expect(draws).toEqual([[RACE_HOOPS_VERTS_PER_INSTANCE, pass.stats.visibleCount, 0, 0]]);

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
