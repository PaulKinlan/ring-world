import { emptyViewState, type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses } from '../frame/passes.ts';
import {
  buildSlipstreamTunnelsShaderWgsl,
  createSlipstreamTunnelsPass,
  flag,
  SLIPSTREAM_TUNNELS_SHADER_WGSL,
} from './pass.ts';
import {
  isSlipstreamInOneillWindow,
  packSlipstreamTunnelsInto,
  SLIPSTREAM_TUNNELS_INSTANCE_FLOATS,
  SLIPSTREAM_TUNNELS_MAX_STREAMS,
  SLIPSTREAM_TUNNELS_PASS_ORDER,
  SLIPSTREAM_TUNNELS_VERTS_PER_INSTANCE,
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
    queue: { writeBuffer: () => {} },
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
    const view = { ...emptyViewState(), s: 12_000, h: 120 };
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
      origin: { absS: 12_000, u: 0, h: 120 },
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

describe('slipstream-tunnels pass & placement (node)', () => {
  it('registers ?flags=slipstream-tunnels cleanly at PASS_ORDER.clouds + 106 (416)', () => {
    expect(flag).toBe('slipstream-tunnels');
    expect(SLIPSTREAM_TUNNELS_PASS_ORDER).toBe(PASS_ORDER.clouds + 106);
    expect(SLIPSTREAM_TUNNELS_PASS_ORDER).toBe(416);
    const entry = discoverPasses().find((e) => e.module.flag === 'slipstream-tunnels');
    expect(entry).toBeDefined();
    expect(entry?.id).toBe('slipstream-tunnels');
  });

  it('composes clean f32 and shader-f16 WGSL with zero FS trig, pow, or derivatives', () => {
    const f32Code = SLIPSTREAM_TUNNELS_SHADER_WGSL;
    const f16Code = buildSlipstreamTunnelsShaderWgsl(true);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');

    for (const code of [f32Code, f16Code]) {
      expect(code).toContain('fn vs(');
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

  it("packs seam-free corridors across s=0 / C and excludes Option B O'Neill window strips", () => {
    const ring = debugRing();
    const outA = new Float32Array(
      SLIPSTREAM_TUNNELS_MAX_STREAMS * SLIPSTREAM_TUNNELS_INSTANCE_FLOATS,
    );
    const outB = new Float32Array(outA.length);
    const viewNearZero = { ...emptyViewState(), s: 180, u: 0, h: 900 };
    const viewWrapped = { ...emptyViewState(), s: ring.circumferenceM + 180, u: 0, h: 900 };

    const countA = packSlipstreamTunnelsInto(ring, viewNearZero, 43_200, outA);
    const countB = packSlipstreamTunnelsInto(ring, viewWrapped, 43_200, outB);
    expect(countA).toBeGreaterThan(4);
    expect(countB).toBe(countA);
    let aheadCount = 0;
    let behindCount = 0;
    for (let k = 0; k < countA; k++) {
      const ds = outA[k * SLIPSTREAM_TUNNELS_INSTANCE_FLOATS] ?? 0;
      if (ds > 0) aheadCount++;
      else behindCount++;
    }
    expect(aheadCount).toBeGreaterThan(0);
    expect(behindCount).toBeGreaterThan(0);
    for (let i = 0; i < countA * SLIPSTREAM_TUNNELS_INSTANCE_FLOATS; i++) {
      expect(Math.abs((outA[i] ?? 0) - (outB[i] ?? 0))).toBeLessThan(1e-3);
    }

    const oneill = makeOptionBCylinder(3);
    const outC = new Float32Array(outA.length);
    const viewC = { ...emptyViewState(), s: 2500, u: 0, h: 60 };
    const countC = packSlipstreamTunnelsInto(oneill, viewC, 43_200, outC, { spawnChance: 1 });
    expect(countC).toBeGreaterThan(0);
    for (let k = 0; k < countC; k++) {
      const base = k * SLIPSTREAM_TUNNELS_INSTANCE_FLOATS;
      const entryDs = outC[base] ?? 0;
      const lenM = outC[base + 3] ?? 0;
      const dirS = outC[base + 4] ?? 0;
      expect(isSlipstreamInOneillWindow(oneill, 2500 + entryDs)).toBe(false);
      expect(isSlipstreamInOneillWindow(oneill, 2500 + entryDs + dirS * lenM * 0.5)).toBe(false);
    }
  });

  it('fast-skips with 0 draws on vacuum, wrecked, underground, inactive, and zero viewport', async () => {
    const pass = createSlipstreamTunnelsPass();
    const { device, draws, makeCtx } = makeFakeDevice({ f16: true });
    await pass.init(device, debugRing());
    expect(pass.stats.usedF16).toBe(true);

    pass.encode(makeCtx());
    expect(draws.length).toBe(1);
    expect(draws[0]?.shared).toBe(true);
    expect(draws[0]?.vertCount).toBe(SLIPSTREAM_TUNNELS_VERTS_PER_INSTANCE);
    expect(pass.stats.lastCoalesced).toBe(true);

    // Vacuum world skips with 0 draws
    const ring = debugRing();
    pass.encode(
      makeCtx({
        ring: {
          ...ring,
          atmosphere: { ...ring.atmosphere, density: 0 },
        },
      }),
    );
    expect(draws.length).toBe(1);
    expect(pass.stats.lastSkipReason).toBe('vacuum');

    // Underground skips with 0 draws
    pass.encode(makeCtx({ view: { ...emptyViewState(), s: 1000, h: -20 } }));
    expect(draws.length).toBe(1);
    expect(pass.stats.lastSkipReason).toBe('underground');

    // Wrecked skips with 0 draws
    pass.encode(makeCtx({ ring: { ...ring, condition: 'wrecked' } }));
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

  it('cleans up buffers if destroy() races init() and meets Rule-9 pack budget', async () => {
    const fake = makeFakeDevice({ blockPipeline: true });
    const pass = createSlipstreamTunnelsPass();
    const initPromise = pass.init(fake.device, debugRing());
    pass.destroy();
    fake.releasePipeline();
    await initPromise;
    expect(fake.destroyed.length).toBe(2);

    const ring = debugRing();
    const view = { ...emptyViewState(), s: 42_000, u: 800, h: 1100 };
    const out = new Float32Array(
      SLIPSTREAM_TUNNELS_MAX_STREAMS * SLIPSTREAM_TUNNELS_INSTANCE_FLOATS,
    );
    const budgetMs = 0.25;
    const budget = await measureBudget(
      () => {
        packSlipstreamTunnelsInto(ring, view, 43_200, out);
      },
      { rounds: 8, warmups: 2, pauseMs: 0 },
    );
    console.info(
      `[slipstream-tunnels-pack] raw=${budget.ms.toFixed(4)}ms norm=${budget.normalisedMs.toFixed(4)}ms (budget ${budgetMs}ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(budgetMs * 10);
  });
});
