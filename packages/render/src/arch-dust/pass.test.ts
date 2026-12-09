import { emptyViewState, type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses } from '../frame/passes.ts';
import {
  ARCH_DUST_SHADER_WGSL,
  buildArchDustShaderWgsl,
  createArchDustPass,
  flag,
} from './pass.ts';
import {
  ARCH_DUST_INSTANCE_FLOATS,
  ARCH_DUST_MAX_COUNT,
  ARCH_DUST_PASS_ORDER,
  ARCH_DUST_VERTS_PER_INSTANCE,
  isArchDustInOneillWindow,
  packArchDustInto,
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
    const view = { ...emptyViewState(), s: 12_000, h: 160 };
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
      origin: { absS: 12_000, u: 0, h: 160 },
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

describe('arch-dust pass & placement (node)', () => {
  it('registers ?flags=arch-dust cleanly at PASS_ORDER.clouds + 110 (420)', () => {
    expect(flag).toBe('arch-dust');
    expect(ARCH_DUST_PASS_ORDER).toBe(PASS_ORDER.clouds + 110);
    expect(ARCH_DUST_PASS_ORDER).toBe(420);
    const entry = discoverPasses().find((e) => e.module.flag === 'arch-dust');
    expect(entry).toBeDefined();
    expect(entry?.id).toBe('arch-dust');
  });

  it('composes valid f32 and shader-f16 WGSL with zero FS trig, pow, or derivatives', () => {
    const f32Code = ARCH_DUST_SHADER_WGSL;
    const f16Code = buildArchDustShaderWgsl(true);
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

  it('packs seam-free deterministic veils across s=0/C and excludes Option B glass windows', () => {
    const ring = debugRing();
    const outA = new Float32Array(ARCH_DUST_MAX_COUNT * ARCH_DUST_INSTANCE_FLOATS);
    const outB = new Float32Array(outA.length);
    const viewNearZero = { ...emptyViewState(), s: 120, u: 0, h: 160 };
    const viewWrapped = { ...emptyViewState(), s: ring.circumferenceM + 120, u: 0, h: 160 };

    const countA = packArchDustInto(ring, viewNearZero, 43_200, outA);
    const countB = packArchDustInto(ring, viewWrapped, 43_200, outB);
    expect(countA).toBeGreaterThan(4);
    expect(countB).toBe(countA);
    for (let i = 0; i < countA * ARCH_DUST_INSTANCE_FLOATS; i++) {
      expect(Math.abs((outA[i] ?? 0) - (outB[i] ?? 0))).toBeLessThan(1e-3);
    }

    const oneill = makeOptionBCylinder(3);
    const outC = new Float32Array(outA.length);
    const viewC = { ...emptyViewState(), s: 2500, u: 0, h: 60 };
    const countC = packArchDustInto(oneill, viewC, 43_200, outC, { spawnChance: 1 });
    expect(countC).toBeGreaterThan(0);
    for (let k = 0; k < countC; k++) {
      const ds = outC[k * ARCH_DUST_INSTANCE_FLOATS] ?? 0;
      expect(isArchDustInOneillWindow(oneill, 2500 + ds)).toBe(false);
    }
  });

  it('fast-skips cleanly with 0 draws on vacuum/wrecked/underground and applies viewport in standalone fallback', async () => {
    const pass = createArchDustPass();
    const fake = makeFakeDevice({ f16: true });
    await pass.init(fake.device, debugRing());
    expect(pass.stats.usedF16).toBe(true);

    pass.encode(fake.makeCtx());
    expect(fake.draws.length).toBe(1);
    expect(fake.draws[0]?.shared).toBe(true);
    expect(fake.draws[0]?.vertCount).toBe(ARCH_DUST_VERTS_PER_INSTANCE);

    // Standalone fallback also invokes applySharedColorViewport safely.
    pass.encode(fake.makeCtx({ sharedColorPass: undefined }));
    expect(fake.draws.length).toBe(2);
    expect(fake.draws[1]?.shared).toBe(false);
    expect(fake.getStandaloneViewports()).toBe(1);

    const ring = debugRing();
    pass.encode(
      fake.makeCtx({
        ring: { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
      }),
    );
    expect(fake.draws.length).toBe(2);
    expect(pass.stats.lastSkipReason).toBe('vacuum');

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
    const pass = createArchDustPass();
    const initPromise = pass.init(fake.device, debugRing());
    pass.destroy();
    fake.releasePipeline();
    await initPromise;
    expect(fake.destroyed.length).toBe(2);

    const ring = debugRing();
    const view = { ...emptyViewState(), s: 42_000, u: 600, h: 160 };
    const out = new Float32Array(ARCH_DUST_MAX_COUNT * ARCH_DUST_INSTANCE_FLOATS);
    const budgetMs = 0.25;
    const budget = await measureBudget(
      () => {
        packArchDustInto(ring, view, 43_200, out);
      },
      { rounds: 8, warmups: 2, pauseMs: 0 },
    );
    console.info(
      `[arch-dust-pack] raw=${budget.ms.toFixed(4)}ms norm=${budget.normalisedMs.toFixed(4)}ms (budget ${budgetMs}ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(budgetMs * 10);
  });
});
