import { emptyViewState, type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses } from '../frame/passes.ts';
import {
  buildWarpGatesShaderWgsl,
  createWarpGatesPass,
  flag,
  WARP_GATES_SHADER_WGSL,
} from './pass.ts';
import {
  isWarpGateInOneillWindow,
  packWarpGatesInto,
  WARP_GATES_INSTANCE_FLOATS,
  WARP_GATES_MAX_COUNT,
  WARP_GATES_PASS_ORDER,
  WARP_GATES_VERTS_PER_INSTANCE,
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
  let standaloneViewports = 0;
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
    const view = { ...emptyViewState(), s: 12_000, h: 640 };
    return {
      device,
      encoder: {
        beginRenderPass: () => ({
          setViewport: () => {
            standaloneViewports++;
          },
          setScissorRect: () => {},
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
      origin: { absS: 12_000, u: 0, h: 640 },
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

  return {
    device,
    destroyed,
    draws,
    getStandaloneViewports: () => standaloneViewports,
    makeCtx,
    releasePipeline: () => resolvePipeline?.(),
  };
}

describe('warp-gates pass & placement (node)', () => {
  it('registers ?flags=warp-gates cleanly at PASS_ORDER.clouds + 109 (419)', () => {
    expect(flag).toBe('warp-gates');
    expect(WARP_GATES_PASS_ORDER).toBe(PASS_ORDER.clouds + 109);
    expect(WARP_GATES_PASS_ORDER).toBe(419);
    const entry = discoverPasses().find((e) => e.module.flag === 'warp-gates');
    expect(entry).toBeDefined();
    expect(entry?.id).toBe('warp-gates');
  });

  it('composes valid f32 and shader-f16 WGSL with zero FS trig, pow, or derivatives', () => {
    const f32Code = WARP_GATES_SHADER_WGSL;
    const f16Code = buildWarpGatesShaderWgsl(true);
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

  it('packs 360-degree corridor gates across s=0/C and excludes Option B windows', () => {
    const ring = debugRing();
    const outA = new Float32Array(WARP_GATES_MAX_COUNT * WARP_GATES_INSTANCE_FLOATS);
    const outB = new Float32Array(outA.length);
    const viewNearZero = { ...emptyViewState(), s: 180, u: 0, h: 640 };
    const viewWrapped = { ...emptyViewState(), s: ring.circumferenceM + 180, u: 0, h: 640 };

    const countA = packWarpGatesInto(ring, viewNearZero, 43_200, outA);
    const countB = packWarpGatesInto(ring, viewWrapped, 43_200, outB);
    expect(countA).toBeGreaterThan(4);
    expect(countB).toBe(countA);
    let ahead = 0;
    let behind = 0;
    for (let k = 0; k < countA; k++) {
      const ds = outA[k * WARP_GATES_INSTANCE_FLOATS] ?? 0;
      if (ds > 0) ahead++;
      else behind++;
    }
    expect(ahead).toBeGreaterThan(0);
    expect(behind).toBeGreaterThan(0);
    for (let i = 0; i < countA * WARP_GATES_INSTANCE_FLOATS; i++) {
      expect(Math.abs((outA[i] ?? 0) - (outB[i] ?? 0))).toBeLessThan(1e-3);
    }

    const oneill = makeOptionBCylinder(3);
    const outC = new Float32Array(outA.length);
    const viewC = { ...emptyViewState(), s: 2500, u: 0, h: 80 };
    const countC = packWarpGatesInto(oneill, viewC, 43_200, outC, { spawnChance: 1 });
    expect(countC).toBeGreaterThan(0);
    for (let k = 0; k < countC; k++) {
      const ds = outC[k * WARP_GATES_INSTANCE_FLOATS] ?? 0;
      expect(isWarpGateInOneillWindow(oneill, 2500 + ds)).toBe(false);
    }
  });

  it('fast-skips cleanly with 0 draws and applies viewport in standalone fallback', async () => {
    const pass = createWarpGatesPass();
    const fake = makeFakeDevice({ f16: true });
    await pass.init(fake.device, debugRing());
    expect(pass.stats.usedF16).toBe(true);

    pass.encode(fake.makeCtx());
    expect(fake.draws.length).toBe(1);
    expect(fake.draws[0]?.shared).toBe(true);
    expect(fake.draws[0]?.vertCount).toBe(WARP_GATES_VERTS_PER_INSTANCE);

    // Standalone fallback also invokes applySharedColorViewport safely.
    pass.encode(fake.makeCtx({ sharedColorPass: undefined }));
    expect(fake.draws.length).toBe(2);
    expect(fake.draws[1]?.shared).toBe(false);
    expect(fake.getStandaloneViewports()).toBe(1);

    const ring = debugRing();
    pass.encode(fake.makeCtx({ view: { ...emptyViewState(), s: 1000, h: -20 } }));
    expect(fake.draws.length).toBe(2);
    expect(pass.stats.lastSkipReason).toBe('underground');

    pass.encode(fake.makeCtx({ ring: { ...ring, condition: 'wrecked' } }));
    expect(fake.draws.length).toBe(2);
    expect(pass.stats.lastSkipReason).toBe('wrecked');

    pass.setActive(false);
    pass.encode(fake.makeCtx());
    expect(fake.draws.length).toBe(2);
    expect(pass.stats.lastSkipReason).toBe('inactive');

    pass.setActive(true);
    pass.encode(
      fake.makeCtx({ targets: { internalWidth: 0, internalHeight: 0 }, width: 0, height: 0 }),
    );
    expect(fake.draws.length).toBe(2);
    expect(pass.stats.lastSkipReason).toBe('zero-viewport');

    pass.destroy();
  });

  it('destroys buffers safely if destroy() races init() and meets Rule-9 pack budget', async () => {
    const fake = makeFakeDevice({ blockPipeline: true });
    const pass = createWarpGatesPass();
    const initPromise = pass.init(fake.device, debugRing());
    pass.destroy();
    fake.releasePipeline();
    await initPromise;
    expect(fake.destroyed.length).toBe(2);

    const ring = debugRing();
    const view = { ...emptyViewState(), s: 42_000, u: 400, h: 640 };
    const out = new Float32Array(WARP_GATES_MAX_COUNT * WARP_GATES_INSTANCE_FLOATS);
    const budgetMs = 0.25;
    const budget = await measureBudget(
      () => {
        packWarpGatesInto(ring, view, 43_200, out);
      },
      { rounds: 8, warmups: 2, pauseMs: 0 },
    );
    console.info(
      `[warp-gates-pack] raw=${budget.ms.toFixed(4)}ms norm=${budget.normalisedMs.toFixed(4)}ms (budget ${budgetMs}ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(budgetMs * 10);
  });
});
