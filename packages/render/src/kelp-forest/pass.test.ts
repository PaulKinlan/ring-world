import { emptyViewState, floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import * as localPassModule from './pass.ts';
import {
  buildKelpForestShaderWgsl,
  createKelpForestPass,
  deviceHasShaderF16,
  flag,
  KELP_FOREST_HDR_CAP,
  KELP_FOREST_PASS_ORDER,
  KELP_FOREST_SHADER_F16_WGSL,
  KELP_FOREST_SHADER_WGSL,
} from './pass.ts';
import {
  isKelpInOneillWindow,
  isKelpPosInOneillWindow,
  KELP_FOREST_CANOPY_Z_M,
  KELP_FOREST_INSTANCE_FLOATS,
  KELP_FOREST_MAX_BED_H_M,
  KELP_FOREST_MAX_CLUSTERS,
  KELP_FOREST_MIN_BED_H_M,
  KELP_FOREST_VERTS_PER_INSTANCE,
  KelpForestCellCache,
  kelpForestOneillBandPairCount,
  kelpForestSkipReason,
  type PackKelpForestResult,
  packKelpForestInto,
  wrapKelpAbsS,
} from './placement.ts';

describe('KelpForestPass (Node unit, ?flags=kelp-forest)', () => {
  it('auto-discovers behind ?flags=kelp-forest at unused order 282 (PASS_ORDER.water + 2)', () => {
    const all = [{ id: 'kelp-forest', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'kelp-forest');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(KELP_FOREST_PASS_ORDER).toBe(PASS_ORDER.water + 2);
    expect(KELP_FOREST_PASS_ORDER).toBeGreaterThan(PASS_ORDER.water);
    expect(KELP_FOREST_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'kelp-forest')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'kelp-forest')).toBe(true);
  });

  it('fast-skips vacuum, wrecked, dry-world, high-altitude, inactive, and out-of-band depths', () => {
    const ring = debugRing();
    expect(kelpForestSkipReason(ring, 20, false)).toBe('inactive');
    expect(kelpForestSkipReason(null, 20, true)).toBe('inactive');
    expect(
      kelpForestSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } }, 20),
    ).toBe('vacuum');
    expect(
      kelpForestSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.02 } }, 20),
    ).toBe('vacuum');
    expect(kelpForestSkipReason({ ...ring, condition: 'wrecked' }, 20)).toBe('wrecked');
    expect(kelpForestSkipReason({ ...ring, oceanFraction: 0 }, 20)).toBe('dry-world');
    expect(kelpForestSkipReason({ ...ring, oceanFraction: 0.01 }, 20)).toBe('dry-world');
    expect(kelpForestSkipReason(ring, 281, true)).toBe('high-altitude');
    expect(kelpForestSkipReason(ring, Number.NaN, true)).toBe('high-altitude');
    expect(kelpForestSkipReason(ring, 280, true)).toBe('ok');

    const out = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const cache = new KelpForestCellCache();
    const res: PackKelpForestResult = { count: 0, cacheHit: false, probes: 0 };
    const view = { ...emptyViewState(), h: 25 };

    // Dry land (+4 m), shallow beach (-1 m), and deep ocean (-22 m) all produce 0 kelp clusters.
    expect(packKelpForestInto(ring, view, () => 4.0, cache, out, res)).toBe(0);
    expect(packKelpForestInto(ring, view, () => -1.0, cache, out, res)).toBe(0);
    expect(packKelpForestInto(ring, view, () => -22.0, cache, out, res)).toBe(0);
  });

  it('packs deterministic wrap-safe coastal kelp across s = 0 / C with 0-probe warm cache hits within CPU budget', async () => {
    const ring = { ...debugRing(), seed: 282901n };
    const outA = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const outB = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const cache = new KelpForestCellCache();
    const res: PackKelpForestResult = { count: 0, cacheHit: false, probes: 0 };
    const coastalShelf = () => -6.5;

    const viewSeam = { ...emptyViewState(), ts0: 0, s: ring.circumferenceM - 12, u: 0, h: 18 };
    const nCold = packKelpForestInto(ring, viewSeam, coastalShelf, cache, outA, res);
    expect(nCold).toBeGreaterThan(16);
    expect(nCold).toBeLessThanOrEqual(KELP_FOREST_MAX_CLUSTERS);
    expect(res.cacheHit).toBe(false);
    expect(res.probes).toBeGreaterThan(0);

    // Warm frame in same 32 m cell hits cache with exact 0 height probes!
    const viewWarm = { ...viewSeam, s: ring.circumferenceM - 8 };
    const nWarm = packKelpForestInto(ring, viewWarm, coastalShelf, cache, outB, res);
    expect(nWarm).toBe(nCold);
    expect(res.cacheHit).toBe(true);
    expect(res.probes).toBe(0);

    let minHalfWidth = Infinity;
    let maxHalfWidth = -Infinity;
    let minSway = Infinity;
    let maxSway = -Infinity;
    let minAmber = Infinity;
    let maxAmber = -Infinity;
    let minModU = Infinity;
    let maxModU = -Infinity;
    for (let i = 0; i < nCold; i++) {
      const o = i * KELP_FOREST_INSTANCE_FLOATS;
      const du = outA[o + 1] ?? 0;
      const bedH = outA[o + 2] ?? 0;
      const topZ = outA[o + 3] ?? 0;
      const halfWidth = outA[o + 5] ?? 0;
      const swayAmp = outA[o + 8] ?? 0;
      const amber = outA[o + 9] ?? 0;
      expect(bedH).toBeGreaterThanOrEqual(KELP_FOREST_MIN_BED_H_M);
      expect(bedH).toBeLessThanOrEqual(KELP_FOREST_MAX_BED_H_M);
      expect(topZ).toBeLessThanOrEqual(KELP_FOREST_CANOPY_Z_M);
      if (halfWidth < minHalfWidth) minHalfWidth = halfWidth;
      if (halfWidth > maxHalfWidth) maxHalfWidth = halfWidth;
      if (swayAmp < minSway) minSway = swayAmp;
      if (swayAmp > maxSway) maxSway = swayAmp;
      if (amber < minAmber) minAmber = amber;
      if (amber > maxAmber) maxAmber = amber;
      const modU = (((du % 32) + 32) % 32) / 32;
      if (modU < minModU) minModU = modU;
      if (modU > maxModU) maxModU = modU;
    }
    // Full 24-bit mixHashU32 spread (regressed 256x bit-shift collapse pinned fields near minimum).
    expect(nCold).toBeGreaterThanOrEqual(24);
    expect(minHalfWidth).toBeLessThan(1.4);
    expect(maxHalfWidth).toBeGreaterThan(2.0);
    expect(minSway).toBeLessThan(1.1);
    expect(maxSway).toBeGreaterThan(1.8);
    expect(minAmber).toBeLessThan(0.2);
    expect(maxAmber).toBeGreaterThan(0.8);
    expect(minModU).toBeLessThan(0.25);
    expect(maxModU).toBeGreaterThan(0.75);

    // Warm-frame pack CPU budget < 0.05 ms real (Rule-9 10x CI cap = 0.5 ms).
    const m = await measureBudget(
      () => packKelpForestInto(ring, viewWarm, coastalShelf, cache, outB, res),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    console.info(
      `[kelp-forest] packKelpForestInto warm normalised=${m.normalisedMs.toFixed(4)} ms (factor=${m.runnerFactor.toFixed(2)}, real budget < 0.05 ms, Rule-9 10x cap 0.5 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(0.5);
  });

  it('strictly excludes O’Neill Option B glass window strips across all 12 circumference sectors', () => {
    const base = debugRing();
    const oneillOptionB: RingSpec = {
      ...base,
      seed: 282337n,
      ends: 'caps',
      bands: 3,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };

    const out = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const cache = new KelpForestCellCache();
    const res: PackKelpForestResult = { count: 0, cacheHit: false, probes: 0 };
    const coastalShelf = () => -6.5;
    let totalChecked = 0;

    for (let k = 0; k < 12; k++) {
      const camS = (k / 12) * oneillOptionB.circumferenceM;
      const view = { ...emptyViewState(), ts0: 0, s: camS, u: 0, h: 18 };
      const count = packKelpForestInto(oneillOptionB, view, coastalShelf, cache, out, res, {
        spawnChance: 0.9,
      });
      for (let i = 0; i < count; i++) {
        const o = i * KELP_FOREST_INSTANCE_FLOATS;
        const ds = out[o] ?? 0;
        const canopyR = out[o + 4] ?? 0;
        const worldAbsS = floorMod(camS + ds, oneillOptionB.circumferenceM);
        expect(isOneillWindowStrip(oneillOptionB, worldAbsS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(
          isOneillWindowStrip(
            oneillOptionB,
            floorMod(worldAbsS - canopyR, oneillOptionB.circumferenceM) /
              oneillOptionB.circumferenceM,
          ),
        ).toBe(false);
        expect(
          isOneillWindowStrip(
            oneillOptionB,
            floorMod(worldAbsS + canopyR, oneillOptionB.circumferenceM) /
              oneillOptionB.circumferenceM,
          ),
        ).toBe(false);
        expect(isKelpInOneillWindow(oneillOptionB, worldAbsS, canopyR)).toBe(false);
        totalChecked++;
      }
    }
    expect(totalChecked).toBeGreaterThan(40);
    expect(isKelpInOneillWindow(oneillOptionB, oneillOptionB.circumferenceM * (1.5 / 6))).toBe(
      true,
    );
  });

  it('builds f16 & f32 WGSL without pow(), coalesces with HiFi-TAA internalWidth/internalHeight viewport, and guards mid-init destroy', async () => {
    expect(KELP_FOREST_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(KELP_FOREST_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(KELP_FOREST_SHADER_WGSL).not.toContain('enable f16;');

    const f16Wgsl = buildKelpForestShaderWgsl(true);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('vec4<f16>');
    expect(f16Wgsl).not.toMatch(/\bpow\s*\(/);

    const pass = createKelpForestPass({ heightSampler: () => -6.5 });
    const ring = { ...debugRing(), seed: 282901n };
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
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 18, timeS: 10 },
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
    expect(draws).toEqual([[KELP_FOREST_VERTS_PER_INSTANCE, pass.stats.visibleCount, 0, 0]]);

    // Standalone fallback sets 5-arg HiFi-TAA internal viewport/scissor and reuses #passDesc.
    const standaloneViewports: number[][] = [];
    const standaloneScissors: number[][] = [];
    const standaloneDescs: unknown[] = [];
    let standaloneEnds = 0;
    const standaloneCtx = {
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 18, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      targets: { internalWidth: 800, internalHeight: 450 },
      encoder: {
        beginRenderPass: (desc: unknown) => {
          standaloneDescs.push(desc);
          return {
            setViewport: (...args: number[]) => standaloneViewports.push(args),
            setScissorRect: (...args: number[]) => standaloneScissors.push(args),
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {},
            end: () => {
              standaloneEnds++;
            },
          };
        },
      },
    };
    pass.encode(standaloneCtx as never);
    pass.encode(standaloneCtx as never);
    expect(pass.stats.lastSkipReason).toBe('ok');
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.drawCalls).toBe(1);
    expect(standaloneEnds).toBe(2);
    expect(standaloneViewports).toEqual([
      [0, 0, 800, 450, 0, 1],
      [0, 0, 800, 450, 0, 1],
    ]);
    expect(standaloneScissors).toEqual([
      [0, 0, 800, 450],
      [0, 0, 800, 450],
    ]);
    expect(standaloneDescs[0]).toBe(standaloneDescs[1]);

    // Missing frameUniforms safely fast-skips as uninitialized with 0 draws.
    pass.encode({ ...standaloneCtx, frameUniforms: undefined } as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(pass.stats.drawCalls).toBe(0);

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
    pass.encode({} as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(pass.stats.drawCalls).toBe(0);
  });

  it('falls back to sync createRenderPipeline, supports hasReadOnlyDepth coalescing, cleans failed init state, and guards invalid encode targets', async () => {
    const ring = { ...debugRing(), seed: 282901n };
    const pass = createKelpForestPass({ heightSampler: () => -6.5 });

    // 1. Failed init clears #device and leaves stats uninitialized.
    const throwingDevice = {
      features: new Set<string>(),
      createBindGroupLayout: () => {
        throw new Error('bgl boom');
      },
    } as unknown as GPUDevice;
    await expect(pass.init(throwingDevice, ring)).rejects.toThrow('bgl boom');
    expect(pass.stats.lastSkipReason).toBe('uninitialized');

    // 2. Sync createRenderPipeline fallback + hasReadOnlyDepth coalescing without standalone views.
    const writeBuffer = vi.fn();
    const createRenderPipeline = vi.fn(() => ({ label: 'sync-kf' }));
    const syncDevice = {
      features: new Set<string>(),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline,
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    await pass.init(syncDevice, ring);
    expect(createRenderPipeline).toHaveBeenCalledTimes(1);
    expect(pass.stats.usedF16).toBe(false);

    const sharedViewport = vi.fn();
    const sharedDraw = vi.fn();
    pass.encode({
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 18, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: sharedViewport,
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: sharedDraw,
        },
      },
    } as unknown as Parameters<typeof pass.encode>[0]);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(sharedViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(writeBuffer).toHaveBeenCalledTimes(2);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);

    // 2b. Identical steady-state reducedMotion frame uploads 0 bytes (0 writeBuffer calls).
    pass.setReducedMotion(true);
    writeBuffer.mockClear();
    const roSteadyCtx = {
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 18, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: sharedViewport,
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: sharedDraw,
        },
      },
    } as unknown as Parameters<typeof pass.encode>[0];
    pass.encode(roSteadyCtx);
    writeBuffer.mockClear();
    pass.encode({ ...roSteadyCtx, timeS: 999 } as unknown as Parameters<typeof pass.encode>[0]);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();
    pass.setReducedMotion(false);

    // 2c. shader-f16 compile failure cleanly falls back to f32 pipeline.
    let f16Attempts = 0;
    const fallbackDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        f16Attempts++;
        if (desc.label?.includes('f16')) {
          throw new Error('simulated f16 compile error');
        }
        return { desc };
      },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;
    await pass.init(fallbackDevice, ring);
    expect(f16Attempts).toBe(2);
    expect(pass.stats.usedF16).toBe(false);

    // 3. Missing encoder.beginRenderPass skips cleanly before writeBuffer.
    writeBuffer.mockClear();
    pass.encode({
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 18, timeS: 11 },
      width: 1280,
      height: 720,
      timeS: 11,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {},
    } as unknown as Parameters<typeof pass.encode>[0]);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
  });

  it('pins WGSL f16/f32 HDR cap, zero pow/derivatives/meta, ordered smoothstep, defaulted Option B 3L+3W, and throwing rp.end() cleanup', async () => {
    expect(KELP_FOREST_SHADER_F16_WGSL).toBe(buildKelpForestShaderWgsl(true));
    expect(KELP_FOREST_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(KELP_FOREST_SHADER_WGSL.startsWith('enable f16;')).toBe(false);

    for (const wgsl of [KELP_FOREST_SHADER_WGSL, KELP_FOREST_SHADER_F16_WGSL]) {
      const code = wgsl.replace(/\/\/[^\n]*/g, '');
      expect(code).toContain(`const KF_HDR_CAP: f32 = ${KELP_FOREST_HDR_CAP};`);
      expect(code).toContain('fn kfClampHdr(');
      expect(code).not.toMatch(/\bdiscard\b/);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      expect(code).not.toMatch(/\bmeta\s*:/);

      const smoothsteps = [
        ...code.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g),
      ];
      expect(smoothsteps.length).toBeGreaterThanOrEqual(7);
      for (const match of smoothsteps) {
        expect(Number(match[1])).toBeLessThan(Number(match[2]));
      }
    }

    // Defaulted O'Neill Option B normalization (even 6, odd 3, omitted bands on oneill-banded-v1 -> 3; Option A & open -> 0).
    const openRing = debugRing();
    const optionA: RingSpec = {
      ...openRing,
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
      circumferenceM: 24_000,
    };
    const optionBEven: RingSpec = {
      ...openRing,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      circumferenceM: 24_000,
    };
    const optionBDefaulted: RingSpec = {
      ...openRing,
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 24_000,
    };

    expect(kelpForestOneillBandPairCount(openRing)).toBe(0);
    expect(kelpForestOneillBandPairCount(optionA)).toBe(0);
    expect(kelpForestOneillBandPairCount(optionBEven)).toBe(3);
    expect(kelpForestOneillBandPairCount(optionBDefaulted)).toBe(3);
    expect(
      kelpForestOneillBandPairCount({
        ...optionBDefaulted,
        generator: '  ONeill-Banded-V1  ',
      }),
    ).toBe(3);
    expect(Number.isFinite(wrapKelpAbsS({ ts0: 1e305, s: 12 }, 24_000))).toBe(true);
    expect(isKelpPosInOneillWindow(optionBDefaulted, { ts0: 1e305, s: 6_000 })).toBeTypeOf(
      'boolean',
    );

    // Multi-tile absS(pos) check across tile-seam wrap.
    const windowAbsS = 6_000 + 24_000 * 8;
    const windowTs0 = Math.floor(windowAbsS / TILE_BASE_M);
    const windowPos = { ts0: windowTs0, s: windowAbsS - windowTs0 * TILE_BASE_M, u: 0, h: 16 };
    const landAbsS = 2_000 + 24_000 * 8;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landPos = { ts0: landTs0, s: landAbsS - landTs0 * TILE_BASE_M, u: 0, h: 16 };

    expect(isKelpPosInOneillWindow(optionBDefaulted, windowPos)).toBe(true);
    expect(isKelpPosInOneillWindow(optionBDefaulted, landPos)).toBe(false);
    expect(isKelpPosInOneillWindow(optionA, windowPos)).toBe(false);

    // Defaulted Option B omits all kelp over Window Strip 1 center.
    const out = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const cache = new KelpForestCellCache();
    const res: PackKelpForestResult = { count: 0, cacheHit: false, probes: 0 };
    const winCount = packKelpForestInto(
      optionBDefaulted,
      { ...emptyViewState(), ...windowPos },
      () => -6.5,
      cache,
      out,
      res,
      { spawnChance: 0.9 },
    );
    expect(winCount).toBe(0);

    // Throwing rp.end() nested finally view cleanup + usingF16 / lastUsedF16 reset on destroy().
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

    expect(deviceHasShaderF16(fakeDevice)).toBe(true);
    const pass = createKelpForestPass({ heightSampler: () => -6.5 });
    await pass.init(fakeDevice, openRing);
    expect(pass.usingF16).toBe(true);

    let capturedDesc: GPURenderPassDescriptor | null = null;
    expect(() =>
      pass.encode({
        ring: openRing,
        view: { ...emptyViewState(), h: 16, timeS: 10 },
        width: 1280,
        height: 720,
        timeS: 10,
        frameUniforms: {} as GPUBuffer,
        colorView: { tag: 'color' } as unknown as GPUTextureView,
        depthView: { tag: 'depth' } as unknown as GPUTextureView,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDesc = desc;
            return {
              setViewport: () => {},
              setScissorRect: () => {},
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {},
              end: () => {
                throw new Error('simulated kelp rp.end throw');
              },
            };
          },
        } as unknown as GPUCommandEncoder,
      } as never),
    ).toThrow('simulated kelp rp.end throw');
    const descObj = capturedDesc as GPURenderPassDescriptor | null;
    const colorAtts = descObj?.colorAttachments as Array<{ view?: unknown }> | undefined;
    expect(colorAtts?.[0]?.view).toBeUndefined();
    expect(
      (descObj?.depthStencilAttachment as { view?: unknown } | undefined)?.view,
    ).toBeUndefined();

    pass.encode({
      ring: openRing,
      view: { ...emptyViewState(), h: 16, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {
        beginRenderPass: () => ({
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {},
        }),
      } as unknown as GPUCommandEncoder,
    } as never);
    expect(pass.lastUsedF16).toBe(true);
    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
  });

  it('skips 0 draws on setSerenityGain(<= 0.005) and uploads distinct ring-native uniform tints per ring seed', async () => {
    const ringA: RingSpec = { ...debugRing(), seed: 101n };
    const ringB: RingSpec = {
      ...debugRing(),
      seed: 999991n,
      star: { ...debugRing().star, colorRGB: [1.18, 0.78, 0.56] },
    };
    const uniformWrites: Float32Array[] = [];
    const writeBuffer = vi.fn((_buf: GPUBuffer, _off: number, data: ArrayBufferView) => {
      if (data.byteLength === 128) {
        uniformWrites.push(
          new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
        );
      }
    });
    const device = {
      features: new Set<string>(),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;
    const enc = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {},
    };
    const mkCtx = (ring: RingSpec) =>
      ({
        ring,
        view: { ...emptyViewState(), h: 16, timeS: 10 },
        width: 1280,
        height: 720,
        timeS: 10,
        frameUniforms: {} as GPUBuffer,
        sharedColorPass: { hasDepth: true, encoder: enc },
      }) as unknown as Parameters<typeof pass.encode>[0];

    const pass = createKelpForestPass({ heightSampler: () => -6.5 });
    await pass.init(device, ringA);
    pass.setSerenityGain(0, 0);
    pass.encode(mkCtx(ringA));
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('inactive');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.setSerenityGain(0.005, 1);
    pass.encode(mkCtx(ringA));
    expect(pass.stats.drawCalls).toBe(0);

    pass.setSerenityGain(1, 1);
    pass.encode(mkCtx(ringA));
    expect(pass.stats.drawCalls).toBe(1);

    pass.setRing(ringB);
    pass.encode(mkCtx(ringB));
    expect(pass.stats.drawCalls).toBe(1);
    expect(uniformWrites.length).toBeGreaterThanOrEqual(2);
    const first = uniformWrites[0];
    const last = uniformWrites[uniformWrites.length - 1];
    expect(first).toBeDefined();
    expect(last).toBeDefined();
    const diff = Boolean(
      first &&
        last &&
        first.slice(16, 28).some((v, idx) => Math.abs(v - (last[16 + idx] ?? v)) > 1e-4),
    );
    expect(diff).toBe(true);
    pass.destroy();
  });
});
