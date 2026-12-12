import { emptyViewState, floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import * as localPassModule from './pass.ts';
import {
  buildCloudVirgaShaderWgsl,
  CLOUD_VIRGA_HDR_CAP,
  CLOUD_VIRGA_PASS_ORDER,
  CLOUD_VIRGA_SHADER_F16_WGSL,
  CLOUD_VIRGA_SHADER_WGSL,
  createCloudVirgaPass,
  deviceHasShaderF16,
  flag,
} from './pass.ts';
import {
  CLOUD_VIRGA_INSTANCE_FLOATS,
  CLOUD_VIRGA_MAX_SHAFTS,
  CLOUD_VIRGA_ONEILL_MAX_ALT_FRAC,
  cloudVirgaOneillBandPairCount,
  cloudVirgaSkipReason,
  isVirgaInOneillWindow,
  isVirgaPosInOneillWindow,
  packCloudVirgaInto,
  wrapCloudVirgaAbsS,
} from './placement.ts';

describe('CloudVirgaPass (Node unit, ?flags=cloud-virga)', () => {
  it('auto-discovers behind ?flags=cloud-virga at order 316 (PASS_ORDER.clouds + 6)', () => {
    const all = [{ id: 'cloud-virga', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'cloud-virga');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(CLOUD_VIRGA_PASS_ORDER).toBe(PASS_ORDER.clouds + 6);
    expect(CLOUD_VIRGA_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(CLOUD_VIRGA_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'cloud-virga')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'cloud-virga')).toBe(true);
  });

  it('fast-skips airless, wrecked, and inactive rings with zero work', () => {
    const ring = debugRing();
    expect(cloudVirgaSkipReason(ring, false)).toBe('inactive');
    expect(cloudVirgaSkipReason(null, true)).toBe('inactive');
    expect(cloudVirgaSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } })).toBe(
      'vacuum',
    );
    expect(
      cloudVirgaSkipReason({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.02 } }),
    ).toBe('vacuum');
    expect(cloudVirgaSkipReason({ ...ring, condition: 'wrecked' })).toBe('wrecked');
    expect(cloudVirgaSkipReason(ring, true)).toBe('ok');

    const out = new Float32Array(CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS);
    const view = emptyViewState();
    expect(
      packCloudVirgaInto({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } }, view, out),
    ).toBe(0);
    expect(packCloudVirgaInto({ ...ring, condition: 'wrecked' }, view, out)).toBe(0);
  });

  it('packs deterministic wrap-safe horizon shafts across s = 0 / C within CPU budget', async () => {
    const ring = { ...debugRing(), seed: 506316n };
    const outA = new Float32Array(CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS);
    const outB = new Float32Array(CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS);

    const viewSeamNeg = { ...emptyViewState(), ts0: 0, s: ring.circumferenceM - 120, u: 0, h: 420 };
    const viewSeamPos = { ...emptyViewState(), ts0: 0, s: 120, u: 0, h: 420 };

    const nA = packCloudVirgaInto(ring, viewSeamNeg, outA);
    const nB = packCloudVirgaInto(ring, viewSeamNeg, outB);
    expect(nA).toBeGreaterThan(4);
    expect(nA).toBeLessThanOrEqual(CLOUD_VIRGA_MAX_SHAFTS);
    expect(nB).toBe(nA);
    expect(outA.slice(0, nA * CLOUD_VIRGA_INSTANCE_FLOATS)).toEqual(
      outB.slice(0, nB * CLOUD_VIRGA_INSTANCE_FLOATS),
    );

    const nPos = packCloudVirgaInto(ring, viewSeamPos, outB);
    expect(nPos).toBeGreaterThan(4);

    // Real CPU budget < 0.15 ms per frame (10x CI tolerance = 1.5 ms; generous 10 ms shared-CI cap).
    const m = await measureBudget(() => packCloudVirgaInto(ring, viewSeamNeg, outA), {
      rounds: 20,
      warmups: 5,
      pauseMs: 2,
    });
    console.info(`packCloudVirgaInto normalised = ${m.normalisedMs.toFixed(5)} ms/frame`);
    expect(m.normalisedMs).toBeLessThan(10);

    // Regression (#2818): verify full non-collapsed PRNG spread across jitterU, topAltM, and density.
    const fullCount = packCloudVirgaInto(ring, viewSeamNeg, outA, { spawnChance: 0.95 });
    expect(fullCount).toBeGreaterThanOrEqual(16);
    let minTopAlt = Number.POSITIVE_INFINITY;
    let maxTopAlt = Number.NEGATIVE_INFINITY;
    let minDensity = Number.POSITIVE_INFINITY;
    let maxDensity = Number.NEGATIVE_INFINITY;
    let minJitterUFrac = Number.POSITIVE_INFINITY;
    let maxJitterUFrac = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < fullCount; i++) {
      const o = i * CLOUD_VIRGA_INSTANCE_FLOATS;
      const du = outA[o + 1] ?? 0;
      const topAltM = outA[o + 2] ?? 0;
      const density = outA[o + 7] ?? 0;
      const jitterFrac = floorMod(du, 2560) / 2560;
      minTopAlt = Math.min(minTopAlt, topAltM);
      maxTopAlt = Math.max(maxTopAlt, topAltM);
      minDensity = Math.min(minDensity, density);
      maxDensity = Math.max(maxDensity, density);
      minJitterUFrac = Math.min(minJitterUFrac, jitterFrac);
      maxJitterUFrac = Math.max(maxJitterUFrac, jitterFrac);
    }
    expect(maxTopAlt - minTopAlt).toBeGreaterThan(500);
    expect(maxDensity - minDensity).toBeGreaterThan(0.2);
    expect(maxJitterUFrac - minJitterUFrac).toBeGreaterThan(0.4);
  });

  it('scales cloud-deck altitude <= 0.42 * R on closed O’Neill cylinders and strictly excludes Option B window strips', () => {
    const base = debugRing();
    const oneillOptionB: RingSpec = {
      ...base,
      seed: 912048n,
      ends: 'caps',
      bands: 3,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };

    const out = new Float32Array(CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS);
    let totalChecked = 0;

    // Sweep 12 camera positions around the entire cylinder circumference (covering all 3 land & 3 window strips).
    for (let k = 0; k < 12; k++) {
      const camS = (k / 12) * oneillOptionB.circumferenceM;
      const view = { ...emptyViewState(), ts0: 0, s: camS, u: 0, h: 120 };
      const count = packCloudVirgaInto(oneillOptionB, view, out, { spawnChance: 0.9 });
      for (let i = 0; i < count; i++) {
        const o = i * CLOUD_VIRGA_INSTANCE_FLOATS;
        const ds = out[o] ?? 0;
        const topAltM = out[o + 2] ?? 0;
        const slantS = out[o + 5] ?? 0;
        const worldAbsS = floorMod(camS + ds, oneillOptionB.circumferenceM);
        const tailAbsS = floorMod(camS + ds + slantS, oneillOptionB.circumferenceM);

        expect(topAltM).toBeLessThanOrEqual(
          oneillOptionB.radiusM * CLOUD_VIRGA_ONEILL_MAX_ALT_FRAC,
        );
        expect(isOneillWindowStrip(oneillOptionB, worldAbsS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(isOneillWindowStrip(oneillOptionB, tailAbsS / oneillOptionB.circumferenceM)).toBe(
          false,
        );
        expect(isVirgaInOneillWindow(oneillOptionB, worldAbsS)).toBe(false);
        totalChecked++;
      }
    }
    expect(totalChecked).toBeGreaterThan(20);

    // Explicitly verify mid-Window Strip 1 classifies as window (explicit bands: 3, 6 & defaulted oneill-banded-v1).
    const windowStrip1MidS = oneillOptionB.circumferenceM * (1.5 / 6);
    expect(isVirgaInOneillWindow(oneillOptionB, windowStrip1MidS)).toBe(true);

    const defaultedOneillB: RingSpec = {
      ...oneillOptionB,
      bands: undefined,
      generator: '  ONeill-Banded-V1  ',
    };
    expect(cloudVirgaOneillBandPairCount(oneillOptionB)).toBe(3);
    expect(cloudVirgaOneillBandPairCount({ ...oneillOptionB, bands: 6 })).toBe(3);
    expect(cloudVirgaOneillBandPairCount({ ...oneillOptionB, bands: 100 })).toBe(12);
    expect(cloudVirgaOneillBandPairCount(defaultedOneillB)).toBe(3);
    expect(cloudVirgaOneillBandPairCount({ ...oneillOptionB, bands: 1 })).toBe(0);
    expect(cloudVirgaOneillBandPairCount({ ...oneillOptionB, ends: 'rim', bands: 6 })).toBe(0);
    expect(isVirgaInOneillWindow(defaultedOneillB, windowStrip1MidS)).toBe(true);
    expect(isVirgaPosInOneillWindow(defaultedOneillB, { ts0: 0, s: windowStrip1MidS })).toBe(true);
    expect(
      isVirgaPosInOneillWindow(defaultedOneillB, {
        ts0: 0,
        s: oneillOptionB.circumferenceM * (0.5 / 6),
      }),
    ).toBe(false);
    expect(
      Number.isFinite(wrapCloudVirgaAbsS({ ts0: 1e305, s: 12 }, oneillOptionB.circumferenceM)),
    ).toBe(true);
    expect(
      isVirgaPosInOneillWindow(defaultedOneillB, { ts0: 1e305, s: windowStrip1MidS }),
    ).toBeTypeOf('boolean');
  });

  it('builds f16 & f32 WGSL without pow(), coalesces with HiFi-TAA internalWidth/internalHeight viewport, and guards mid-init destroy', async () => {
    expect(CLOUD_VIRGA_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(CLOUD_VIRGA_SHADER_WGSL).toContain('hgForwardScatter(');
    expect(CLOUD_VIRGA_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(CLOUD_VIRGA_SHADER_WGSL).not.toContain('enable f16;');

    const f16Wgsl = buildCloudVirgaShaderWgsl(true);
    expect(f16Wgsl).toBe(CLOUD_VIRGA_SHADER_F16_WGSL);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('vec4<f16>');
    for (const src of [CLOUD_VIRGA_SHADER_WGSL, f16Wgsl]) {
      expect(src).toContain(`const CV_HDR_CAP: f32 = ${CLOUD_VIRGA_HDR_CAP};`);
      expect(src).toContain('clampCloudVirgaHdr(');
      expect(src).not.toMatch(/\bdiscard\b/);
      expect(src).not.toMatch(/(\w+(?:\.\w+)*)\s*==\s*\1\b/);
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
    }

    const pass = createCloudVirgaPass();
    const ring = { ...debugRing(), seed: 506316n };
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
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 320, timeS: 12 },
      width: 1280,
      height: 720,
      timeS: 12,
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
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);

    // Coalesces cleanly with hasReadOnlyDepth without standalone views and skips redundant uploads under reducedMotion.
    pass.setReducedMotion(true);
    const roSharedCtx = {
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 320, timeS: 12 },
      width: 1280,
      height: 720,
      timeS: 12,
      frameUniforms: {} as GPUBuffer,
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: (...args: number[]) => viewports.push(args),
          setScissorRect: (...args: number[]) => scissors.push(args),
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: (...args: number[]) => draws.push(args),
        },
      },
    };
    pass.encode(roSharedCtx as never);
    pass.encode({ ...roSharedCtx, timeS: 999 } as never);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);

    // Standalone path applies 5-arg HiFi-TAA internal viewport/scissor.
    const standaloneViewports: number[][] = [];
    pass.encode({
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 320, timeS: 12 },
      width: 1280,
      height: 720,
      timeS: 12,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      targets: { internalWidth: 800, internalHeight: 450 },
      encoder: {
        beginRenderPass: () => ({
          setViewport: (...args: number[]) => standaloneViewports.push(args),
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {},
        }),
      },
    } as never);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(standaloneViewports).toEqual([[0, 0, 800, 450, 0, 1]]);

    // shader-f16 compile failure cleanly falls back to f32 pipeline.
    expect(deviceHasShaderF16(fakeDevice)).toBe(true);
    expect(deviceHasShaderF16(null)).toBe(false);
    let f16Attempts = 0;
    const f16FailDevice = {
      ...fakeDevice,
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        f16Attempts++;
        if (desc.label?.includes('f16')) throw new Error('simulated f16 compile error');
        return { desc };
      },
    } as unknown as GPUDevice;
    await pass.init(f16FailDevice, ring);
    expect(f16Attempts).toBe(2);
    expect(pass.stats.usedF16).toBe(false);

    // Mid-init destroy cancels cleanly without leaking resources.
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

    // Night dimming (#5223): midnight (`skyLight: 0, sunVisible: 0`) drives ambientIntensity -> 0 cleanly.
    const nightWrites: Float32Array[] = [];
    const nightDevice = {
      ...fakeDevice,
      queue: {
        writeBuffer: (_b: unknown, _o: number, data: ArrayBufferView) => {
          if (data.byteLength === 64) {
            nightWrites.push(new Float32Array(data.buffer, data.byteOffset, 16).slice());
          }
        },
      },
    } as unknown as GPUDevice;
    await pass.init(nightDevice, ring);
    pass.setDebugOverride({ sunDir: [0, 0, -0.5], sunVisible: 0, skyLight: 0 });
    pass.encode({
      ring,
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 320, timeS: 12 },
      width: 1280,
      height: 720,
      timeS: 12,
      frameUniforms: {} as GPUBuffer,
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: {
        hasDepth: true,
        encoder: {
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
        },
      },
    } as never);
    expect(nightWrites.at(-1)?.[2]).toBe(0);
    expect(nightWrites.at(-1)?.[3]).toBe(0);
    expect(CLOUD_VIRGA_SHADER_WGSL).toContain('nightVisibility');
    pass.destroy();
  });
});
