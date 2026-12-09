import { emptyViewState, floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { isOneillWindowStrip } from '../sky/oneill.ts';
import {
  buildCloudVirgaShaderWgsl,
  CLOUD_VIRGA_PASS_ORDER,
  CLOUD_VIRGA_SHADER_WGSL,
  createCloudVirgaPass,
  flag,
} from './pass.ts';
import {
  CLOUD_VIRGA_INSTANCE_FLOATS,
  CLOUD_VIRGA_MAX_SHAFTS,
  CLOUD_VIRGA_ONEILL_MAX_ALT_FRAC,
  cloudVirgaSkipReason,
  isVirgaInOneillWindow,
  packCloudVirgaInto,
} from './placement.ts';

describe('CloudVirgaPass (Node unit, ?flags=cloud-virga)', () => {
  it('auto-discovers behind ?flags=cloud-virga at order 316 (PASS_ORDER.clouds + 6)', () => {
    const all = discoverPasses();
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
    expect(m.normalisedMs).toBeLessThan(10);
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

    // Explicitly verify mid-Window Strip 1 classifies as window.
    const windowStrip1MidS = oneillOptionB.circumferenceM * (1.5 / 6);
    expect(isVirgaInOneillWindow(oneillOptionB, windowStrip1MidS)).toBe(true);
  });

  it('builds f16 & f32 WGSL without pow(), coalesces with HiFi-TAA internalWidth/internalHeight viewport, and guards mid-init destroy', async () => {
    expect(CLOUD_VIRGA_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(CLOUD_VIRGA_SHADER_WGSL).toContain('hgForwardScatter(');
    expect(CLOUD_VIRGA_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(CLOUD_VIRGA_SHADER_WGSL).not.toContain('enable f16;');

    const f16Wgsl = buildCloudVirgaShaderWgsl(true);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('vec4<f16>');
    expect(f16Wgsl).not.toMatch(/\bpow\s*\(/);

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
    // WGSL optimization invariants: zero discard, hoisted fast minimax sine, pure-f32 fallback preserved.
    expect(CLOUD_VIRGA_SHADER_WGSL).toContain('cvFastSinV2(');
    expect(CLOUD_VIRGA_SHADER_WGSL).not.toContain('discard;');
    expect(f16Wgsl).toContain('cvFastSinV2(');
    expect(f16Wgsl).not.toContain('discard;');

    pass.encode({} as never);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(pass.stats.drawCalls).toBe(0);
  });

  it('applies 5-arg standalone viewport (640x360 internal + fallback on invalid dims) and guards missing targets', async () => {
    const pass = createCloudVirgaPass();
    const ring = { ...debugRing(), seed: 506316n };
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
      view: { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 320, timeS: 12 },
      width: 1280,
      height: 720,
      timeS: 12,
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
    pass.encode(makeStandaloneCtx(0, Number.NaN) as never);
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
