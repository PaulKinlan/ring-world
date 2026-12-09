import { emptyViewState, floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import {
  buildFlycycleRibbonsShaderWgsl,
  createFlycycleRibbonsPass,
  FLYCYCLE_RIBBONS_PASS_ORDER,
  FLYCYCLE_RIBBONS_SHADER_WGSL,
  flag,
} from './pass.ts';
import {
  FLYCYCLE_RIBBONS_CELL_M,
  FLYCYCLE_RIBBONS_INSTANCE_FLOATS,
  FLYCYCLE_RIBBONS_MAX_COUNT,
  FLYCYCLE_RIBBONS_VERTS_PER_INSTANCE,
  flycycleRibbonsSkipReason,
  isFlycycleRibbonInOneillWindow,
  packFlycycleRibbonsInto,
} from './placement.ts';

describe('FlycycleRibbonsPass (Node unit, ?flags=flycycle-ribbons)', () => {
  it('auto-discovers behind ?flags=flycycle-ribbons at unused order 423 (PASS_ORDER.clouds + 113)', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'flycycle-ribbons');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(FLYCYCLE_RIBBONS_PASS_ORDER).toBe(PASS_ORDER.clouds + 113);
    expect(FLYCYCLE_RIBBONS_PASS_ORDER).toBe(423);
    expect(FLYCYCLE_RIBBONS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(FLYCYCLE_RIBBONS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'flycycle-ribbons')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'flycycle-ribbons')).toBe(true);
  });

  it('fast-skips vacuum, wrecked, subterranean, and inactive states cleanly', () => {
    const ring = debugRing();
    expect(flycycleRibbonsSkipReason(ring, false, 120)).toBe('inactive');
    expect(flycycleRibbonsSkipReason(null, true, 120)).toBe('inactive');
    expect(
      flycycleRibbonsSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        true,
        120,
      ),
    ).toBe('vacuum');
    expect(flycycleRibbonsSkipReason({ ...ring, condition: 'wrecked' }, true, 120)).toBe('wrecked');
    expect(flycycleRibbonsSkipReason(ring, true, -20)).toBe('underground');
    expect(flycycleRibbonsSkipReason(ring, true, 120)).toBe('ok');
  });

  it('packs deterministic wrap-safe ribbons across s = 0 / C with full salted PRNG spread within CPU budget', async () => {
    const ring = { ...debugRing(), seed: 368519n };
    const outA = new Float32Array(FLYCYCLE_RIBBONS_MAX_COUNT * FLYCYCLE_RIBBONS_INSTANCE_FLOATS);
    const outB = new Float32Array(FLYCYCLE_RIBBONS_MAX_COUNT * FLYCYCLE_RIBBONS_INSTANCE_FLOATS);

    const viewSeam = { ...emptyViewState(), ts0: 0, s: ring.circumferenceM - 25, u: 0, h: 160 };
    const nA = packFlycycleRibbonsInto(ring, viewSeam, 12, outA, { spawnChance: 0.95 });
    const nB = packFlycycleRibbonsInto(ring, viewSeam, 12, outB, { spawnChance: 0.95 });
    expect(nA).toBe(nB);
    expect(nA).toBeGreaterThanOrEqual(20);
    expect(Array.from(outA.subarray(0, nA * 16))).toEqual(Array.from(outB.subarray(0, nB * 16)));

    // Verify full non-collapsed PRNG spread across ribbonLen, wingSpan, bankAmp, pulseFreq, phase01, ionMix, jitterU.
    let minPhase = Number.POSITIVE_INFINITY;
    let maxPhase = Number.NEGATIVE_INFINITY;
    let minIonMix = Number.POSITIVE_INFINITY;
    let maxIonMix = Number.NEGATIVE_INFINITY;
    let minJitterUFrac = Number.POSITIVE_INFINITY;
    let maxJitterUFrac = Number.NEGATIVE_INFINITY;
    let minAlt = Number.POSITIVE_INFINITY;
    let maxAlt = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < nA; i++) {
      const o = i * FLYCYCLE_RIBBONS_INSTANCE_FLOATS;
      const du = outA[o + 1] ?? 0;
      const alt = outA[o + 2] ?? 0;
      const phase01 = outA[o + 10] ?? 0;
      const ionMix = outA[o + 11] ?? 0;
      const uFrac = floorMod(du, FLYCYCLE_RIBBONS_CELL_M) / FLYCYCLE_RIBBONS_CELL_M;

      minAlt = Math.min(minAlt, alt);
      maxAlt = Math.max(maxAlt, alt);
      minPhase = Math.min(minPhase, phase01);
      maxPhase = Math.max(maxPhase, phase01);
      minIonMix = Math.min(minIonMix, ionMix);
      maxIonMix = Math.max(maxIonMix, ionMix);
      minJitterUFrac = Math.min(minJitterUFrac, uFrac);
      maxJitterUFrac = Math.max(maxJitterUFrac, uFrac);
    }

    expect(maxJitterUFrac - minJitterUFrac).toBeGreaterThan(0.5);
    expect(minPhase).toBeLessThan(0.15);
    expect(maxPhase).toBeGreaterThan(0.85);
    expect(minIonMix).toBeLessThan(0.15);
    expect(maxIonMix).toBeGreaterThan(0.85);
    expect(minAlt).toBeGreaterThanOrEqual(85);
    expect(maxAlt).toBeLessThanOrEqual(680);

    const m = await measureBudget(
      () => packFlycycleRibbonsInto(ring, viewSeam, 12, outA, { spawnChance: 0.5 }),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    console.info(
      `[flycycle-ribbons/node] packFlycycleRibbonsInto: normalised=${m.normalisedMs.toFixed(4)}ms rawMedian=${m.ms.toFixed(4)}ms factor=${m.runnerFactor.toFixed(2)}`,
    );
    expect(m.normalisedMs).toBeLessThan(10);
  });

  it('strictly excludes O’Neill Option B glass window strips across all sectors (windowBandPairCount)', () => {
    const base = debugRing();
    const oneillOptionB: RingSpec = {
      ...base,
      seed: 368991n,
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };
    expect(windowBandPairCount(oneillOptionB)).toBe(3);

    const out = new Float32Array(FLYCYCLE_RIBBONS_MAX_COUNT * FLYCYCLE_RIBBONS_INSTANCE_FLOATS);
    let totalChecked = 0;

    for (let k = 0; k < 12; k++) {
      const camS = (k / 12) * oneillOptionB.circumferenceM;
      const view = { ...emptyViewState(), ts0: 0, s: camS, u: 0, h: 300 };
      const count = packFlycycleRibbonsInto(oneillOptionB, view, 10, out, {
        spawnChance: 0.92,
      });
      for (let i = 0; i < count; i++) {
        const o = i * FLYCYCLE_RIBBONS_INSTANCE_FLOATS;
        const ds = out[o] ?? 0;
        const ribbonLen = out[o + 3] ?? 0;
        const dirS = out[o + 4] ?? 0;
        const noseS = floorMod(camS + ds, oneillOptionB.circumferenceM);
        const tailS = floorMod(noseS - dirS * ribbonLen, oneillOptionB.circumferenceM);
        expect(isOneillWindowStrip(oneillOptionB, noseS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(isOneillWindowStrip(oneillOptionB, tailS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(isFlycycleRibbonInOneillWindow(oneillOptionB, noseS)).toBe(false);
        expect(isFlycycleRibbonInOneillWindow(oneillOptionB, tailS)).toBe(false);
        totalChecked++;
      }
    }
    expect(totalChecked).toBeGreaterThan(20);
    expect(
      isFlycycleRibbonInOneillWindow(oneillOptionB, oneillOptionB.circumferenceM * (1.5 / 6)),
    ).toBe(true);
  });

  it('builds clean f16 & f32 WGSL (all trig in f32 VS, 0 pow/dpdx/fwidth), coalesces HiFi-TAA viewport, and cancels mid-init destroy', async () => {
    for (const code of [FLYCYCLE_RIBBONS_SHADER_WGSL, buildFlycycleRibbonsShaderWgsl(true)]) {
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      expect(code).not.toContain('workgroupBarrier');
    }
    expect(FLYCYCLE_RIBBONS_SHADER_WGSL).not.toContain('enable f16;');
    expect(buildFlycycleRibbonsShaderWgsl(true)).toContain('enable f16;');

    // Fragment body must contain zero sin/cos calls (trig evaluated strictly in f32 VS).
    const fsIndex = FLYCYCLE_RIBBONS_SHADER_WGSL.indexOf('fn fs(');
    expect(fsIndex).toBeGreaterThan(0);
    const fsBody = FLYCYCLE_RIBBONS_SHADER_WGSL.slice(fsIndex);
    expect(fsBody).not.toMatch(/\b(sin|cos|tan|pow|dpdx|dpdy|fwidth)\s*\(/);

    const pass = createFlycycleRibbonsPass();
    const ring = { ...debugRing(), seed: 368519n };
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
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 160, timeS: 10 },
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
    expect(draws).toEqual([[FLYCYCLE_RIBBONS_VERTS_PER_INSTANCE, pass.stats.visibleCount, 0, 0]]);

    // Mid-init destroy cleans up created GPU buffers cleanly.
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
