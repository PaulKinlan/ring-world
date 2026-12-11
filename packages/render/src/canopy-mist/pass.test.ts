import { emptyViewState, floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import * as localPassModule from './pass.ts';
import {
  buildCanopyMistShaderWgsl,
  CANOPY_MIST_HDR_CAP,
  CANOPY_MIST_PASS_ORDER,
  CANOPY_MIST_SHADER_F16_WGSL,
  CANOPY_MIST_SHADER_WGSL,
  createCanopyMistPass,
  deviceHasShaderF16,
  flag,
} from './pass.ts';
import {
  CANOPY_MIST_INSTANCE_FLOATS,
  CANOPY_MIST_MAX_ELEV_M,
  CANOPY_MIST_MAX_WISPS,
  CanopyMistCellCache,
  canopyMistOneillBandPairCount,
  canopyMistSkipReason,
  computeCanopyCeilingM,
  isCanopyMistInOneillWindow,
  isCanopyMistPosInOneillWindow,
  type PackCanopyMistResult,
  packCanopyMistInto,
  wrapCanopyMistAbsS,
} from './placement.ts';

describe('CanopyMistPass (Node unit, ?flags=canopy-mist)', () => {
  it('auto-discovers behind ?flags=canopy-mist at unused order 318 (PASS_ORDER.clouds + 8)', () => {
    const all = [{ id: 'canopy-mist', module: localPassModule }] satisfies PassEntry[];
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
    expect(canopyMistSkipReason(ring, Number.NaN, true)).toBe('high-altitude');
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
    pass.encode({} as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(pass.stats.drawCalls).toBe(0);
  });

  it('pins WGSL f16/f32 HDR cap, zero pow/derivatives/meta, ordered smoothstep, defaulted Option B 3L+3W, standalone 5-arg viewport, and throwing rp.end() cleanup', async () => {
    expect(CANOPY_MIST_SHADER_F16_WGSL).toBe(buildCanopyMistShaderWgsl(true));
    expect(CANOPY_MIST_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(CANOPY_MIST_SHADER_WGSL.startsWith('enable f16;')).toBe(false);

    for (const wgsl of [CANOPY_MIST_SHADER_WGSL, CANOPY_MIST_SHADER_F16_WGSL]) {
      const code = wgsl.replace(/\/\/[^\n]*/g, '');
      expect(code).toContain(`const CM_HDR_CAP: f32 = ${CANOPY_MIST_HDR_CAP};`);
      expect(code).toContain('fn cmClampHdr(');
      expect(code).not.toMatch(/\bdiscard\b/);
      expect(code).not.toMatch(/(\w+(?:\.\w+)*)\s*==\s*\1\b/);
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

    expect(canopyMistOneillBandPairCount(openRing)).toBe(0);
    expect(canopyMistOneillBandPairCount(optionA)).toBe(0);
    expect(canopyMistOneillBandPairCount(optionBEven)).toBe(3);
    expect(canopyMistOneillBandPairCount(optionBDefaulted)).toBe(3);
    expect(
      canopyMistOneillBandPairCount({
        ...optionBDefaulted,
        generator: '  ONeill-Banded-V1  ',
      }),
    ).toBe(3);
    expect(Number.isFinite(wrapCanopyMistAbsS({ ts0: 1e305, s: 12 }, 24_000))).toBe(true);
    expect(isCanopyMistPosInOneillWindow(optionBDefaulted, { ts0: 1e305, s: 6_000 })).toBeTypeOf(
      'boolean',
    );

    // Multi-tile absS(pos) check across tile-seam wrap.
    const windowAbsS = 6_000 + 24_000 * 7;
    const windowTs0 = Math.floor(windowAbsS / TILE_BASE_M);
    const windowPos = { ts0: windowTs0, s: windowAbsS - windowTs0 * TILE_BASE_M, u: 0, h: 150 };
    const landAbsS = 2_000 + 24_000 * 7;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landPos = { ts0: landTs0, s: landAbsS - landTs0 * TILE_BASE_M, u: 0, h: 150 };

    expect(isCanopyMistPosInOneillWindow(optionBDefaulted, windowPos)).toBe(true);
    expect(isCanopyMistPosInOneillWindow(optionBDefaulted, landPos)).toBe(false);
    expect(isCanopyMistPosInOneillWindow(optionA, windowPos)).toBe(false);

    // Defaulted Option B omits all wisps over Window Strip 1 center.
    const out = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
    const cache = new CanopyMistCellCache();
    const res: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };
    const winCount = packCanopyMistInto(
      optionBDefaulted,
      { ...emptyViewState(), ...windowPos },
      () => 85,
      cache,
      out,
      res,
      { spawnChance: 0.9 },
    );
    expect(winCount).toBe(0);

    // Standalone 5-arg viewport, zero-writeBuffer skip on invalid encoder, throwing rp.end() cleanup, and usingF16/lastUsedF16 reset.
    let writeCalls = 0;
    const fakeDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: () => {
          writeCalls++;
        },
      },
    } as unknown as GPUDevice;

    expect(deviceHasShaderF16(fakeDevice)).toBe(true);
    const pass = createCanopyMistPass({ heightSampler: () => 85.0 });
    await pass.init(fakeDevice, openRing);
    expect(pass.usingF16).toBe(true);

    // Missing beginRenderPass skips BEFORE writeBuffer.
    pass.encode({
      ring: openRing,
      view: { ...emptyViewState(), h: 150, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {} as GPUCommandEncoder,
    } as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(writeCalls).toBe(0);

    // Standalone path applies 5-arg applySharedColorViewport & clears views even when rp.end() throws.
    const standaloneViewports: number[][] = [];
    const standaloneScissors: number[][] = [];
    let capturedDesc: GPURenderPassDescriptor | null = null;
    expect(() =>
      pass.encode({
        ring: openRing,
        view: { ...emptyViewState(), h: 150, timeS: 10 },
        width: 1280,
        height: 720,
        timeS: 10,
        targets: { internalWidth: 640, internalHeight: 360 },
        frameUniforms: {} as GPUBuffer,
        colorView: { tag: 'color' } as unknown as GPUTextureView,
        depthView: { tag: 'depth' } as unknown as GPUTextureView,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDesc = desc;
            return {
              setViewport: (...args: number[]) => standaloneViewports.push(args),
              setScissorRect: (...args: number[]) => standaloneScissors.push(args),
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {},
              end: () => {
                throw new Error('simulated canopy rp.end throw');
              },
            };
          },
        } as unknown as GPUCommandEncoder,
      } as never),
    ).toThrow('simulated canopy rp.end throw');
    expect(standaloneViewports).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(standaloneScissors).toEqual([[0, 0, 640, 360]]);
    const descObj = capturedDesc as GPURenderPassDescriptor | null;
    const colorAtts = descObj?.colorAttachments as Array<{ view?: unknown }> | undefined;
    expect(colorAtts?.[0]?.view).toBeUndefined();
    expect(
      (descObj?.depthStencilAttachment as { view?: unknown } | undefined)?.view,
    ).toBeUndefined();

    // Normal standalone draw sets lastUsedF16 === true; destroy() resets both.
    pass.encode({
      ring: openRing,
      view: { ...emptyViewState(), h: 150, timeS: 10 },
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

    // Coalesces cleanly with hasReadOnlyDepth without standalone views and skips redundant uploads under reducedMotion.
    pass.setReducedMotion(true);
    const roSharedCtx = {
      ring: openRing,
      view: { ...emptyViewState(), h: 150, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
        },
      },
    };
    pass.encode(roSharedCtx as never);
    const writesBeforeSteady = writeCalls;
    pass.encode({ ...roSharedCtx, timeS: 999 } as never);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(writesBeforeSteady);

    // shader-f16 compile failure cleanly falls back to f32 pipeline.
    let pipeAttempts = 0;
    const f16FailDevice = {
      ...fakeDevice,
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        pipeAttempts++;
        if (desc.label?.includes('f16')) throw new Error('simulated f16 compile error');
        return { desc };
      },
    } as unknown as GPUDevice;
    await pass.init(f16FailDevice, openRing);
    expect(pipeAttempts).toBe(2);
    expect(pass.usingF16).toBe(false);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.stats.lastUploadedBytes).toBe(0);

    // Dry/glacial/atoll/volcanic biomes skip as 'no-canopy' with 0 probes, 0 writes, and 0 draws.
    for (const gen of [
      'desert-dunes-v1',
      'salt-flats-v1',
      'mesa-buttes-v1',
      'badlands-hoodoos-v1',
      'glacial-icecap-v1',
      'coral-atoll-v1',
      'volcanic-caldera-v1',
    ]) {
      expect(canopyMistSkipReason({ ...openRing, generator: gen }, 150, true), gen).toBe(
        'no-canopy',
      );
    }
    const skipCache = new CanopyMistCellCache();
    const skipRes: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };
    expect(
      packCanopyMistInto(
        { ...openRing, generator: 'desert-dunes-v1' },
        { ...emptyViewState(), h: 150 },
        () => 85,
        skipCache,
        new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS),
        skipRes,
      ),
    ).toBe(0);
    expect(skipRes.probes).toBe(0);

    await pass.init(fakeDevice, { ...openRing, generator: 'desert-dunes-v1' });
    const writesBeforeSkip = writeCalls;
    pass.encode({
      ...roSharedCtx,
      ring: { ...openRing, generator: 'desert-dunes-v1' },
    } as never);
    expect(pass.stats.lastSkipReason).toBe('no-canopy');
    expect(pass.stats.drawCalls).toBe(0);
    expect(writeCalls).toBe(writesBeforeSkip);
    pass.destroy();
  });
});
