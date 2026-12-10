import { emptyViewState, floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import {
  buildIcebergDriftShaderWgsl,
  createIcebergDriftPass,
  flag,
  ICEBERG_DRIFT_PASS_ORDER,
  ICEBERG_DRIFT_SHADER_WGSL,
} from './pass.ts';
import {
  ICEBERG_DRIFT_CELL_M,
  ICEBERG_DRIFT_INSTANCE_FLOATS,
  ICEBERG_DRIFT_MAX_COUNT,
  ICEBERG_DRIFT_VERTS_PER_INSTANCE,
  IcebergDriftCellCache,
  icebergDriftSkipReason,
  isIcebergInOneillWindow,
  type PackIcebergDriftResult,
  packIcebergDriftInto,
} from './placement.ts';

describe('IcebergDriftPass (Node unit, ?flags=iceberg-drift)', () => {
  it('auto-discovers behind ?flags=iceberg-drift at unused order 287 (PASS_ORDER.water + 7)', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'iceberg-drift');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(ICEBERG_DRIFT_PASS_ORDER).toBe(PASS_ORDER.water + 7);
    expect(ICEBERG_DRIFT_PASS_ORDER).toBeGreaterThan(PASS_ORDER.water);
    expect(ICEBERG_DRIFT_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'iceberg-drift')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'iceberg-drift')).toBe(true);
  });

  it('fast-skips vacuum, wrecked, dry-world, inactive, and non-deep terrain (bedH > -4 m)', () => {
    const ring = debugRing();
    expect(icebergDriftSkipReason(ring, false)).toBe('inactive');
    expect(icebergDriftSkipReason(null, true)).toBe('inactive');
    expect(
      icebergDriftSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } }),
    ).toBe('vacuum');
    expect(
      icebergDriftSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.02 } }),
    ).toBe('vacuum');
    expect(icebergDriftSkipReason({ ...ring, condition: 'wrecked' })).toBe('wrecked');
    expect(icebergDriftSkipReason({ ...ring, oceanFraction: 0 })).toBe('dry-world');
    expect(icebergDriftSkipReason({ ...ring, oceanFraction: 0.01 })).toBe('dry-world');
    expect(icebergDriftSkipReason(ring, true)).toBe('ok');

    const out = new Float32Array(ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS);
    const cache = new IcebergDriftCellCache();
    const res: PackIcebergDriftResult = { count: 0, cacheHit: false, probes: 0 };
    const view = emptyViewState();

    // Dry land (+10 m) and shallow beach (-2 m) both produce 0 icebergs.
    expect(packIcebergDriftInto(ring, view, () => 10, cache, out, res)).toBe(0);
    expect(packIcebergDriftInto(ring, view, () => -2.0, cache, out, res)).toBe(0);
  });

  it('packs deterministic wrap-safe icebergs across s = 0 / C with 0-probe warm cache hits within CPU budget', async () => {
    const ring = { ...debugRing(), seed: 287419n };
    const outA = new Float32Array(ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS);
    const outB = new Float32Array(ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS);
    const cache = new IcebergDriftCellCache();
    const res: PackIcebergDriftResult = { count: 0, cacheHit: false, probes: 0 };
    const deepOcean = () => -28.0;

    const viewSeam = { ...emptyViewState(), ts0: 0, s: ring.circumferenceM - 45, u: 0, h: 35 };
    const nCold = packIcebergDriftInto(ring, viewSeam, deepOcean, cache, outA, res);
    expect(nCold).toBeGreaterThan(8);
    expect(nCold).toBeLessThanOrEqual(ICEBERG_DRIFT_MAX_COUNT);
    expect(res.cacheHit).toBe(false);
    expect(res.probes).toBeGreaterThan(0);

    // Warm frame in the same 192 m cell hits cache with exact 0 height probes!
    const viewWarm = { ...viewSeam, s: ring.circumferenceM - 30 };
    const nWarm = packIcebergDriftInto(ring, viewWarm, deepOcean, cache, outB, res);
    expect(nWarm).toBe(nCold);
    expect(res.cacheHit).toBe(true);
    expect(res.probes).toBe(0);

    // Verify physical iceberg bounds: diameter 8..36 m (radius 4..18 m), freeboard 2..14 m.
    for (let i = 0; i < nCold; i++) {
      const o = i * ICEBERG_DRIFT_INSTANCE_FLOATS;
      const radiusM = outA[o + 2] ?? 0;
      const freeboardM = outA[o + 3] ?? 0;
      expect(radiusM).toBeGreaterThanOrEqual(4);
      expect(radiusM).toBeLessThanOrEqual(18);
      expect(freeboardM).toBeGreaterThanOrEqual(2);
      expect(freeboardM).toBeLessThanOrEqual(14);
    }

    // Warm-frame pack CPU budget < 0.05 ms real (10 ms generous shared-CI cap).
    const m = await measureBudget(
      () => packIcebergDriftInto(ring, viewWarm, deepOcean, cache, outB, res),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    console.info(
      `[iceberg-drift/node] packIcebergDriftInto warm: normalised=${m.normalisedMs.toFixed(4)}ms rawMedian=${m.ms.toFixed(4)}ms factor=${m.runnerFactor.toFixed(2)}`,
    );
    expect(m.normalisedMs).toBeLessThan(10);
  });

  it('produces full uncollapsed PRNG spread for freeboardM, phase01, jitterU, shelfDepthM, and ridgeSeed (#2877)', () => {
    const ring = { ...debugRing(), seed: 287419n };
    const out = new Float32Array(ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS);
    const cache = new IcebergDriftCellCache();
    const res: PackIcebergDriftResult = { count: 0, cacheHit: false, probes: 0 };
    const deepOcean = () => -28.0;

    let minTabularFreeboard = Number.POSITIVE_INFINITY;
    let maxTabularFreeboard = Number.NEGATIVE_INFINITY;
    let minFloeFreeboard = Number.POSITIVE_INFINITY;
    let maxFloeFreeboard = Number.NEGATIVE_INFINITY;
    let minPhase = Number.POSITIVE_INFINITY;
    let maxPhase = Number.NEGATIVE_INFINITY;
    let minRidge = Number.POSITIVE_INFINITY;
    let maxRidge = Number.NEGATIVE_INFINITY;
    let minJitterUFrac = Number.POSITIVE_INFINITY;
    let maxJitterUFrac = Number.NEGATIVE_INFINITY;
    let minShelf = Number.POSITIVE_INFINITY;
    let maxShelf = Number.NEGATIVE_INFINITY;

    const view = { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 35 };
    const count = packIcebergDriftInto(ring, view, deepOcean, cache, out, res, {
      spawnChance: 0.95,
    });
    expect(count).toBeGreaterThanOrEqual(48);

    for (let i = 0; i < count; i++) {
      const o = i * ICEBERG_DRIFT_INSTANCE_FLOATS;
      const du = out[o + 1] ?? 0;
      const freeboardM = out[o + 3] ?? 0;
      const shelfDepthM = out[o + 5] ?? 0;
      const phase01 = out[o + 6] ?? 0;
      const ridgeSeed = out[o + 7] ?? 0;
      const isTabular = (out[o + 8] ?? 0) > 0.5;

      const uFrac = floorMod(du, ICEBERG_DRIFT_CELL_M) / ICEBERG_DRIFT_CELL_M;
      minJitterUFrac = Math.min(minJitterUFrac, uFrac);
      maxJitterUFrac = Math.max(maxJitterUFrac, uFrac);

      if (isTabular) {
        minTabularFreeboard = Math.min(minTabularFreeboard, freeboardM);
        maxTabularFreeboard = Math.max(maxTabularFreeboard, freeboardM);
      } else {
        minFloeFreeboard = Math.min(minFloeFreeboard, freeboardM);
        maxFloeFreeboard = Math.max(maxFloeFreeboard, freeboardM);
      }
      minShelf = Math.min(minShelf, shelfDepthM);
      maxShelf = Math.max(maxShelf, shelfDepthM);
      minPhase = Math.min(minPhase, phase01);
      maxPhase = Math.max(maxPhase, phase01);
      minRidge = Math.min(minRidge, ridgeSeed);
      maxRidge = Math.max(maxRidge, ridgeSeed);
    }

    expect(maxJitterUFrac - minJitterUFrac).toBeGreaterThan(0.5);
    expect(minTabularFreeboard).toBeLessThan(6.0);
    expect(maxTabularFreeboard).toBeGreaterThan(11.5);
    expect(minFloeFreeboard).toBeLessThan(2.4);
    expect(maxFloeFreeboard).toBeGreaterThan(3.3);
    expect(minShelf).toBeLessThan(1.2);
    expect(maxShelf).toBeGreaterThan(2.6);
    expect(minPhase).toBeLessThan(0.12);
    expect(maxPhase).toBeGreaterThan(0.88);
    expect(minRidge).toBeLessThan(0.12);
    expect(maxRidge).toBeGreaterThan(0.88);
  });

  it('strictly excludes O’Neill Option B glass window strips across all 12 circumference sectors', () => {
    const base = debugRing();
    const oneillOptionB: RingSpec = {
      ...base,
      seed: 287991n,
      ends: 'caps',
      bands: 3,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };

    const out = new Float32Array(ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS);
    const cache = new IcebergDriftCellCache();
    const res: PackIcebergDriftResult = { count: 0, cacheHit: false, probes: 0 };
    const deepOcean = () => -24.0;
    let totalChecked = 0;

    for (let k = 0; k < 12; k++) {
      const camS = (k / 12) * oneillOptionB.circumferenceM;
      const view = { ...emptyViewState(), ts0: 0, s: camS, u: 0, h: 45 };
      const count = packIcebergDriftInto(oneillOptionB, view, deepOcean, cache, out, res, {
        spawnChance: 0.9,
      });
      for (let i = 0; i < count; i++) {
        const o = i * ICEBERG_DRIFT_INSTANCE_FLOATS;
        const ds = out[o] ?? 0;
        const radiusM = out[o + 2] ?? 0;
        const worldAbsS = floorMod(camS + ds, oneillOptionB.circumferenceM);
        expect(isOneillWindowStrip(oneillOptionB, worldAbsS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(
          isOneillWindowStrip(
            oneillOptionB,
            floorMod(worldAbsS - radiusM, oneillOptionB.circumferenceM) /
              oneillOptionB.circumferenceM,
          ),
        ).toBe(false);
        expect(
          isOneillWindowStrip(
            oneillOptionB,
            floorMod(worldAbsS + radiusM, oneillOptionB.circumferenceM) /
              oneillOptionB.circumferenceM,
          ),
        ).toBe(false);
        expect(isIcebergInOneillWindow(oneillOptionB, worldAbsS, radiusM)).toBe(false);
        totalChecked++;
      }
    }
    expect(totalChecked).toBeGreaterThan(20);
    expect(isIcebergInOneillWindow(oneillOptionB, oneillOptionB.circumferenceM * (1.5 / 6))).toBe(
      true,
    );
  });

  it('builds f16 & f32 WGSL without discard/pow(), coalesces and handles standalone 640x360 viewport, and guards mid-init destroy', async () => {
    expect(ICEBERG_DRIFT_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(ICEBERG_DRIFT_SHADER_WGSL).not.toContain('discard;');
    expect(ICEBERG_DRIFT_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(ICEBERG_DRIFT_SHADER_WGSL).not.toContain('enable f16;');

    const f16Wgsl = buildIcebergDriftShaderWgsl(true);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('vec4<f16>');
    expect(f16Wgsl).not.toContain('discard;');
    expect(f16Wgsl).not.toMatch(/\bpow\s*\(/);

    const pass = createIcebergDriftPass({ heightSampler: () => -24.0 });
    const ring = { ...debugRing(), seed: 287419n };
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
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 40, timeS: 14 },
      width: 1280,
      height: 720,
      timeS: 14,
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
    expect(draws).toEqual([[ICEBERG_DRIFT_VERTS_PER_INSTANCE, pass.stats.visibleCount, 0, 0]]);

    // Standalone fallback applies 640x360 viewport and clears attachment views even if end() throws.
    viewports.length = 0;
    scissors.length = 0;
    let standaloneDesc: GPURenderPassDescriptor | undefined;
    expect(() =>
      pass.encode({
        ring,
        view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 40, timeS: 14 },
        width: 1280,
        height: 720,
        timeS: 14,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            standaloneDesc = desc;
            return {
              setViewport: (...args: number[]) => viewports.push(args),
              setScissorRect: (...args: number[]) => scissors.push(args),
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {},
              end() {
                throw new Error('simulated-ib-end');
              },
            };
          },
        },
        targets: { internalWidth: 640, internalHeight: 360 },
      } as never),
    ).toThrow('simulated-ib-end');
    expect(viewports).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 640, 360]]);
    const descAfter = standaloneDesc as GPURenderPassDescriptor | undefined;
    const ibColAtt = (
      descAfter?.colorAttachments as GPURenderPassColorAttachment[] | undefined
    )?.[0];
    expect(ibColAtt?.view).toBeUndefined();
    expect(descAfter?.depthStencilAttachment?.view).toBeUndefined();

    // Missing frameUniforms -> clean uninitialized guard
    pass.encode({
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 40, timeS: 14 },
      width: 1280,
      height: 720,
      timeS: 14,
    } as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(pass.stats.drawCalls).toBe(0);

    // Mid-init destroy cancels cleanly without leaking GPU buffers.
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
