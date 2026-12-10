import { emptyViewState, floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import * as localPassModule from './pass.ts';
import {
  buildWingtipTrailsShaderWgsl,
  createWingtipTrailsPass,
  flag,
  WINGTIP_TRAILS_PASS_ORDER,
  WINGTIP_TRAILS_SHADER_F16_WGSL,
  WINGTIP_TRAILS_SHADER_WGSL,
} from './pass.ts';
import {
  isContrailInOneillWindow,
  packWingtipTrailsInto,
  WINGTIP_TRAILS_INSTANCE_FLOATS,
  WINGTIP_TRAILS_MAX_CONTRAILS,
  WINGTIP_TRAILS_ONEILL_MAX_ALT_FRAC,
  WINGTIP_TRAILS_ONEILL_MIN_ALT_FRAC,
  WINGTIP_TRAILS_OPEN_MAX_ALT_M,
  WINGTIP_TRAILS_OPEN_MIN_ALT_M,
  WINGTIP_TRAILS_VERTS_PER_INSTANCE,
  wingtipTrailsOneillBandPairCount,
  wingtipTrailsSkipReason,
  wrapWingtipTrailsAbsS,
} from './placement.ts';

describe('WingtipTrailsPass (Node unit, ?flags=wingtip-trails)', () => {
  it('auto-discovers behind ?flags=wingtip-trails at unused order 353 (PASS_ORDER.clouds + 43)', () => {
    const all = [{ id: 'wingtip-trails', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'wingtip-trails');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(WINGTIP_TRAILS_PASS_ORDER).toBe(PASS_ORDER.clouds + 43);
    expect(WINGTIP_TRAILS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(WINGTIP_TRAILS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'wingtip-trails')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'wingtip-trails')).toBe(true);
  });

  it('fast-skips airless, wrecked, and inactive rings with zero work', () => {
    const ring = debugRing();
    expect(wingtipTrailsSkipReason(ring, false)).toBe('inactive');
    expect(wingtipTrailsSkipReason(null, true)).toBe('inactive');
    expect(
      wingtipTrailsSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } }),
    ).toBe('vacuum');
    expect(
      wingtipTrailsSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.02 } }),
    ).toBe('vacuum');
    expect(wingtipTrailsSkipReason({ ...ring, condition: 'wrecked' })).toBe('wrecked');
    expect(wingtipTrailsSkipReason(ring, true)).toBe('ok');

    const out = new Float32Array(WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS);
    const view = emptyViewState();
    expect(
      packWingtipTrailsInto(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
        view,
        10,
        out,
      ),
    ).toBe(0);
    expect(packWingtipTrailsInto({ ...ring, condition: 'wrecked' }, view, 10, out)).toBe(0);
  });

  it('packs deterministic wrap-safe open-ring corridors (600..4200 m) within CPU budget', async () => {
    const ring = { ...debugRing(), seed: 535311n };
    const outA = new Float32Array(WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS);
    const outB = new Float32Array(WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS);
    const viewSeam = { ...emptyViewState(), ts0: 0, s: ring.circumferenceM - 150, u: 0, h: 900 };

    const nA = packWingtipTrailsInto(ring, viewSeam, 12.5, outA);
    const nB = packWingtipTrailsInto(ring, viewSeam, 12.5, outB);
    expect(nA).toBeGreaterThan(4);
    expect(nA).toBeLessThanOrEqual(WINGTIP_TRAILS_MAX_CONTRAILS);
    expect(nB).toBe(nA);
    expect(outA.slice(0, nA * WINGTIP_TRAILS_INSTANCE_FLOATS)).toEqual(
      outB.slice(0, nB * WINGTIP_TRAILS_INSTANCE_FLOATS),
    );

    for (let i = 0; i < nA; i++) {
      const altM = outA[i * WINGTIP_TRAILS_INSTANCE_FLOATS + 2] ?? 0;
      expect(altM).toBeGreaterThanOrEqual(WINGTIP_TRAILS_OPEN_MIN_ALT_M);
      expect(altM).toBeLessThanOrEqual(WINGTIP_TRAILS_OPEN_MAX_ALT_M);
    }

    // Verify full PRNG attribute spread (no bit-shift collapse) & both positive/negative climbDropM (#2839).
    const fullOut = new Float32Array(WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS);
    const fullN = packWingtipTrailsInto(
      ring,
      { ...emptyViewState(), ts0: 0, s: 1000, u: 0, h: 1200 },
      12.5,
      fullOut,
      { spawnChance: 0.95 },
    );
    expect(fullN).toBeGreaterThanOrEqual(12);
    let minSpan = Number.POSITIVE_INFINITY;
    let maxSpan = Number.NEGATIVE_INFINITY;
    let minPhase = Number.POSITIVE_INFINITY;
    let maxPhase = Number.NEGATIVE_INFINITY;
    let minDensity = Number.POSITIVE_INFINITY;
    let maxDensity = Number.NEGATIVE_INFINITY;
    let posClimb = 0;
    let negClimb = 0;
    for (let i = 0; i < fullN; i++) {
      const o = i * WINGTIP_TRAILS_INSTANCE_FLOATS;
      const span = fullOut[o + 6] ?? 0;
      const phase = fullOut[o + 10] ?? 0;
      const dens = fullOut[o + 11] ?? 0;
      const climb = fullOut[o + 12] ?? 0;
      if (span < minSpan) minSpan = span;
      if (span > maxSpan) maxSpan = span;
      if (phase < minPhase) minPhase = phase;
      if (phase > maxPhase) maxPhase = phase;
      if (dens < minDensity) minDensity = dens;
      if (dens > maxDensity) maxDensity = dens;
      if (climb > 5) posClimb++;
      if (climb < -5) negClimb++;
    }
    expect(maxSpan - minSpan).toBeGreaterThan(8);
    expect(maxPhase - minPhase).toBeGreaterThan(0.4);
    expect(maxDensity - minDensity).toBeGreaterThan(0.15);
    expect(posClimb).toBeGreaterThan(0);
    expect(negClimb).toBeGreaterThan(0);

    // Real CPU budget < 0.15 ms per frame (10x CI tolerance = 1.5 ms; generous 10 ms shared-CI cap).
    const m = await measureBudget(() => packWingtipTrailsInto(ring, viewSeam, 12.5, outA), {
      rounds: 20,
      warmups: 5,
      pauseMs: 2,
    });
    expect(m.normalisedMs).toBeLessThan(10);
  });

  it('keeps closed O’Neill cylinder corridors strictly within [0.15*R, 0.45*R] and excludes Option B window strips', () => {
    const base = debugRing();
    const oneillOptionB: RingSpec = {
      ...base,
      seed: 953204n,
      ends: 'caps',
      bands: 3,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };

    const out = new Float32Array(WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS);
    let totalChecked = 0;

    for (let k = 0; k < 12; k++) {
      const camS = (k / 12) * oneillOptionB.circumferenceM;
      const view = { ...emptyViewState(), ts0: 0, s: camS, u: 0, h: 300 };
      const count = packWingtipTrailsInto(oneillOptionB, view, 18.0, out, { spawnChance: 0.9 });
      for (let i = 0; i < count; i++) {
        const o = i * WINGTIP_TRAILS_INSTANCE_FLOATS;
        const ds = out[o] ?? 0;
        const altM = out[o + 2] ?? 0;
        const trailLenM = out[o + 3] ?? 0;
        const dirS = out[o + 4] ?? 0;
        const noseAbsS = floorMod(camS + ds, oneillOptionB.circumferenceM);
        const midAbsS = floorMod(noseAbsS - dirS * trailLenM * 0.5, oneillOptionB.circumferenceM);
        const tailAbsS = floorMod(noseAbsS - dirS * trailLenM, oneillOptionB.circumferenceM);

        expect(altM).toBeGreaterThanOrEqual(
          oneillOptionB.radiusM * WINGTIP_TRAILS_ONEILL_MIN_ALT_FRAC - 1e-3,
        );
        expect(altM).toBeLessThanOrEqual(
          oneillOptionB.radiusM * WINGTIP_TRAILS_ONEILL_MAX_ALT_FRAC + 1e-3,
        );
        expect(isOneillWindowStrip(oneillOptionB, noseAbsS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(isOneillWindowStrip(oneillOptionB, midAbsS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(isOneillWindowStrip(oneillOptionB, tailAbsS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(isContrailInOneillWindow(oneillOptionB, noseAbsS)).toBe(false);
        totalChecked++;
      }
    }
    expect(totalChecked).toBeGreaterThan(20);
    expect(isContrailInOneillWindow(oneillOptionB, oneillOptionB.circumferenceM * (1.5 / 6))).toBe(
      true,
    );
  });

  it('builds f16 & f32 WGSL without pow(), coalesces with HiFi-TAA internalWidth/internalHeight viewport, and guards mid-init destroy', async () => {
    expect(WINGTIP_TRAILS_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(WINGTIP_TRAILS_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(WINGTIP_TRAILS_SHADER_WGSL).not.toContain('enable f16;');

    const f16Wgsl = buildWingtipTrailsShaderWgsl(true);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('vec3<f16>');
    expect(f16Wgsl).toContain('vec4<f16>');
    expect(f16Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f16Wgsl.replace(/\/\/.*$/gm, '')).not.toMatch(/\bdiscard\b/);

    const pass = createWingtipTrailsPass();
    const ring = { ...debugRing(), seed: 535311n };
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
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 1200, timeS: 20 },
      width: 1280,
      height: 720,
      timeS: 20,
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
    expect(draws).toEqual([[WINGTIP_TRAILS_VERTS_PER_INSTANCE, pass.stats.visibleCount, 0, 0]]);

    // Standalone fallback also applies HiFi-TAA internalWidth/internalHeight viewport & scissor.
    const standaloneViewports: number[][] = [];
    const standaloneScissors: number[][] = [];
    let endedStandalone = 0;
    pass.encode({
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 1200, timeS: 20 },
      width: 1280,
      height: 720,
      timeS: 20,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      targets: { internalWidth: 640, internalHeight: 360 },
      encoder: {
        beginRenderPass: () => ({
          setViewport: (...args: number[]) => standaloneViewports.push(args),
          setScissorRect: (...args: number[]) => standaloneScissors.push(args),
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {
            endedStandalone++;
          },
        }),
      } as unknown as GPUCommandEncoder,
    } as never);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(pass.stats.drawCalls).toBe(1);
    expect(endedStandalone).toBe(1);
    expect(standaloneViewports).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(standaloneScissors).toEqual([[0, 0, 640, 360]]);

    // Missing frameUniforms fast-skips cleanly without throwing.
    pass.encode({
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 1200, timeS: 20 },
      width: 1280,
      height: 720,
      timeS: 20,
      frameUniforms: null,
    } as never);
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

  it('hardens wrapWingtipTrailsAbsS, Option B band pairs, trimmed wrecked skip, WGSL safety, f16->f32 fallback, and steady-frame upload dedup', async () => {
    const ring = { ...debugRing(), seed: 535311n };

    // Overflow-safe wrap at ts0 = 1e305 and -0 -> 0 normalization.
    const wrappedHuge = wrapWingtipTrailsAbsS({ ts0: 1e305, s: -250 }, ring.circumferenceM);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapWingtipTrailsAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

    // isCappedCylinder-guarded Option B band pairs: open ring is always 0 even with generator='oneill-banded-v1'.
    expect(
      wingtipTrailsOneillBandPairCount({
        ...ring,
        ends: 'rim',
        generator: 'oneill-banded-v1',
        bands: undefined,
      }),
    ).toBe(0);
    expect(
      wingtipTrailsOneillBandPairCount({
        ...ring,
        ends: 'caps',
        generator: 'oneill-banded-v1',
        bands: undefined,
      }),
    ).toBe(3);
    expect(wingtipTrailsOneillBandPairCount({ ...ring, ends: 'caps', bands: 0 })).toBe(0);
    expect(wingtipTrailsOneillBandPairCount({ ...ring, ends: 'caps', bands: 6 })).toBe(3);
    expect(wingtipTrailsOneillBandPairCount({ ...ring, ends: 'caps', bands: 3 })).toBe(3);
    expect(wingtipTrailsOneillBandPairCount({ ...ring, ends: 'caps', bands: 100 })).toBe(12);

    // Trimmed lowercase 'wrecked' fast-skip.
    expect(
      wingtipTrailsSkipReason({
        ...ring,
        condition: '  WRECKED  ' as unknown as RingSpec['condition'],
      }),
    ).toBe('wrecked');

    // Static WGSL invariants on both f32 and f16 variants.
    for (const wgsl of [WINGTIP_TRAILS_SHADER_WGSL, WINGTIP_TRAILS_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('clampWingtipTrailHdr(');
      expect(wgsl).toContain('wtCulledVOut(');
      expect(wgsl).not.toMatch(/\bnormalize\s*\(/);
      expect(wgsl).not.toMatch(/\bdiscard\b/);
    }

    // shader-f16 compile failure cleanly falls back to f32, and steady frames deduplicate GPU uploads.
    let writeCalls = 0;
    let shaderCompileAttempts = 0;
    const fallbackDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: (desc: { code: string }) => {
        shaderCompileAttempts++;
        if (desc.code.includes('enable f16;')) {
          throw new Error('synthetic f16 compile failure');
        }
        return {};
      },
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

    const pass = createWingtipTrailsPass();
    await pass.init(fallbackDevice, ring);
    expect(shaderCompileAttempts).toBe(2);
    expect(pass.usingF16).toBe(false);
    expect(pass.stats.usedF16).toBe(false);

    // Missing standalone encoder/views skips cleanly BEFORE writeBuffer.
    pass.encode({
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 1200, timeS: 20 },
      width: 1280,
      height: 720,
      timeS: 20,
      frameUniforms: {} as GPUBuffer,
    } as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(writeCalls).toBe(0);

    // Steady-state frames on hasReadOnlyDepth sharedColorPass deduplicate uploads to 0 bytes.
    const roCtx = {
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 1200, timeS: 20 },
      width: 1280,
      height: 720,
      timeS: 20,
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
    } as never;
    pass.encode(roCtx);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    const writesAfterFirst = writeCalls;

    pass.encode(roCtx);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(writesAfterFirst);

    pass.destroy();
  });
});
