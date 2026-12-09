import { emptyViewState, type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses } from '../frame/passes.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import {
  buildSolarTransitsShaderWgsl,
  createSolarTransitsPass,
  flag,
  SOLAR_TRANSITS_SHADER_WGSL,
} from './pass.ts';
import {
  isGlintInOneillWindow,
  packSolarTransitsInto,
  SOLAR_TRANSITS_INSTANCE_FLOATS,
  SOLAR_TRANSITS_MAX_GLINTS,
  SOLAR_TRANSITS_PASS_ORDER,
  solarTransitsSkipReason,
} from './placement.ts';

function makeOptionBCylinder(bands = 3): RingSpec {
  const base = debugRing(2 * Math.PI * 3200);
  return {
    ...base,
    ringClass: 'cylinder',
    widthM: 12_000,
    ends: 'caps',
    bands,
  };
}

function makeFakeDevice(opts: { f16?: boolean; blockPipeline?: boolean } = {}) {
  const destroyed: string[] = [];
  const draws: Array<{ vertCount: number; instCount: number; shared: boolean }> = [];
  let resolvePipeline: (() => void) | null = null;

  const device = {
    features: { has: (f: string) => f === 'shader-f16' && opts.f16 === true },
    queue: {
      writeBuffer: () => {},
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({}),
    createRenderPipelineAsync: () =>
      opts.blockPipeline
        ? new Promise((resolve) => {
            resolvePipeline = () => resolve({});
          })
        : Promise.resolve({}),
    createBuffer: (desc: { label?: string }) => ({
      destroy: () => destroyed.push(desc.label ?? 'buf'),
    }),
    createBindGroup: () => ({}),
  } as unknown as GPUDevice;

  const makeCtx = (overrides: Record<string, unknown> = {}) => {
    const view = { ...emptyViewState(), s: 10_000, h: 120 };
    return {
      device,
      encoder: {
        beginRenderPass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: (vertCount: number, instCount: number) =>
            draws.push({ vertCount, instCount, shared: false }),
          end: () => {},
        }),
      },
      colorView: {},
      depthView: {},
      frameUniforms: {},
      view,
      origin: { absS: 10_000, u: 0, h: 120 },
      ring: debugRing(),
      timeS: 43_200,
      quality: 'high',
      width: 1280,
      height: 720,
      targets: { internalWidth: 960, internalHeight: 540 },
      sharedColorPass: {
        hasDepth: true,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: (vertCount: number, instCount: number) =>
            draws.push({ vertCount, instCount, shared: true }),
        },
      },
      ...overrides,
    } as unknown as FrameContext;
  };

  return { device, destroyed, draws, makeCtx, releasePipeline: () => resolvePipeline?.() };
}

describe('solar-transits pass & placement (node)', () => {
  it('registers ?flags=solar-transits cleanly at PASS_ORDER.clouds + 105 (415)', () => {
    expect(flag).toBe('solar-transits');
    expect(SOLAR_TRANSITS_PASS_ORDER).toBe(PASS_ORDER.clouds + 105);
    expect(SOLAR_TRANSITS_PASS_ORDER).toBe(415);
    const entry = discoverPasses().find((e) => e.module.flag === 'solar-transits');
    expect(entry).toBeDefined();
    expect(entry?.id).toBe('solar-transits');
  });

  it('composes valid WGSL for both f32 and shader-f16 with zero FS trig, pow, or derivatives', () => {
    const f32Code = SOLAR_TRANSITS_SHADER_WGSL;
    const f16Code = buildSolarTransitsShaderWgsl(true);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');

    for (const code of [f32Code, f16Code]) {
      expect(code).toContain(SCENE_COLOR_FORMAT ? 'fn vs(' : 'fn vs(');
      expect(code).toContain('fn fs(');
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
      const fsStart = code.indexOf('fn fs(');
      expect(fsStart).toBeGreaterThan(-1);
      const fsBody = code.slice(fsStart);
      expect(fsBody).not.toMatch(/\b(sin|cos|tan|atan|asin|acos)\s*\(/);
      expect(fsBody).not.toMatch(/\b(workgroupBarrier|storageBarrier)\b/);
    }
  });

  it('packs seam-free deterministic arch glints across ring boundary and excludes Option B windows', () => {
    const ring = debugRing();
    const outA = new Float32Array(SOLAR_TRANSITS_MAX_GLINTS * SOLAR_TRANSITS_INSTANCE_FLOATS);
    const outB = new Float32Array(outA.length);
    const viewNearZero = { ...emptyViewState(), s: 120, u: 0, h: 150 };
    const viewWrapped = { ...emptyViewState(), s: ring.circumferenceM + 120, u: 0, h: 150 };

    const countA = packSolarTransitsInto(ring, viewNearZero, 43_200, outA);
    const countB = packSolarTransitsInto(ring, viewWrapped, 43_200, outB);
    expect(countA).toBeGreaterThan(4);
    expect(countB).toBe(countA);
    for (let i = 0; i < countA * SOLAR_TRANSITS_INSTANCE_FLOATS; i++) {
      expect(Math.abs((outA[i] ?? 0) - (outB[i] ?? 0))).toBeLessThan(1e-3);
    }

    // Check Option B glass window exclusion on capped cylinder with windowBandPairCount >= 1
    const oneill = makeOptionBCylinder(3);
    const outC = new Float32Array(outA.length);
    const viewC = { ...emptyViewState(), s: 2500, u: 0, h: 40 };
    const countC = packSolarTransitsInto(oneill, viewC, 43_200, outC, { spawnChance: 1 });
    expect(countC).toBeGreaterThan(0);
    for (let k = 0; k < countC; k++) {
      const ds = outC[k * SOLAR_TRANSITS_INSTANCE_FLOATS] ?? 0;
      expect(isGlintInOneillWindow(oneill, 2500 + ds)).toBe(false);
    }
  });

  it('skips cleanly (0 draws) when inactive, wrecked, underground, or zero-viewport, and coalesces when ready', async () => {
    const pass = createSolarTransitsPass();
    const { device, draws, makeCtx } = makeFakeDevice({ f16: true });
    await pass.init(device, debugRing());
    expect(pass.stats.usedF16).toBe(true);

    pass.encode(makeCtx());
    expect(draws.length).toBe(1);
    expect(draws[0]?.shared).toBe(true);
    expect(draws[0]?.vertCount).toBe(72);
    expect(pass.stats.lastCoalesced).toBe(true);

    // Underground skips with 0 draws
    pass.encode(makeCtx({ view: { ...emptyViewState(), s: 1000, h: -25 } }));
    expect(draws.length).toBe(1);
    expect(pass.stats.lastSkipReason).toBe('underground');
    expect(solarTransitsSkipReason(debugRing(), { ...emptyViewState(), h: -25 }, true)).toBe(
      'underground',
    );

    // Wrecked skips with 0 draws
    pass.encode(makeCtx({ ring: { ...debugRing(), condition: 'wrecked' } }));
    expect(draws.length).toBe(1);
    expect(pass.stats.lastSkipReason).toBe('wrecked');

    // Inactive skips with 0 draws
    pass.setActive(false);
    pass.encode(makeCtx());
    expect(draws.length).toBe(1);
    expect(pass.stats.lastSkipReason).toBe('inactive');

    // Zero viewport skips with 0 draws
    pass.setActive(true);
    pass.encode(makeCtx({ targets: { internalWidth: 0, internalHeight: 0 }, width: 0, height: 0 }));
    expect(draws.length).toBe(1);
    expect(pass.stats.lastSkipReason).toBe('zero-viewport');

    pass.destroy();
  });

  it('destroys transient buffers safely when destroy() fires mid-init and meets Rule-9 pack budget', async () => {
    const fake = makeFakeDevice({ blockPipeline: true });
    const pass = createSolarTransitsPass();
    const initPromise = pass.init(fake.device, debugRing());
    pass.destroy();
    fake.releasePipeline();
    await initPromise;
    expect(fake.destroyed.length).toBe(2);

    const ring = debugRing();
    const view = { ...emptyViewState(), s: 42_000, u: 1200, h: 120 };
    const out = new Float32Array(SOLAR_TRANSITS_MAX_GLINTS * SOLAR_TRANSITS_INSTANCE_FLOATS);
    const budgetMs = 0.25;
    const budget = await measureBudget(
      () => {
        packSolarTransitsInto(ring, view, 43_200, out);
      },
      { rounds: 8, warmups: 2, pauseMs: 0 },
    );
    console.info(
      `[solar-transits-pack] raw=${budget.ms.toFixed(4)}ms norm=${budget.normalisedMs.toFixed(4)}ms (budget ${budgetMs}ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(budgetMs * 10);
  });
});
