import {
  type CraftTelemetry,
  emptyViewState,
  type FrameContext,
  PASS_ORDER,
  type RingSpec,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses } from '../frame/passes.ts';
import {
  buildCraftShieldsShaderWgsl,
  CRAFT_SHIELDS_SHADER_WGSL,
  createCraftShieldsPass,
  flag,
} from './pass.ts';
import {
  CRAFT_SHIELDS_INSTANCE_FLOATS,
  CRAFT_SHIELDS_MAX_COUNT,
  CRAFT_SHIELDS_PASS_ORDER,
  CRAFT_SHIELDS_VERTS_PER_INSTANCE,
  isCraftShieldInOneillWindow,
  packCraftShieldsInto,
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
    const view = { ...emptyViewState(), s: 14_000, h: 640 };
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
      origin: { absS: 14_000, u: 0, h: 640 },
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

describe('craft-shields pass & placement (node)', () => {
  it('registers ?flags=craft-shields cleanly at PASS_ORDER.clouds + 103 (413)', () => {
    expect(flag).toBe('craft-shields');
    expect(CRAFT_SHIELDS_PASS_ORDER).toBe(PASS_ORDER.clouds + 103);
    expect(CRAFT_SHIELDS_PASS_ORDER).toBe(413);
    const entry = discoverPasses().find((e) => e.module.flag === 'craft-shields');
    expect(entry).toBeDefined();
    expect(entry?.id).toBe('craft-shields');
  });

  it('composes valid f32 and shader-f16 WGSL with zero FS trig, pow, or derivatives', () => {
    const f32Code = CRAFT_SHIELDS_SHADER_WGSL;
    const f16Code = buildCraftShieldsShaderWgsl(true);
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

  it('packs seam-free domes across s=0/C, handles reactive mounted telemetry, and excludes Option B windows', () => {
    const ring = debugRing();
    const outA = new Float32Array(CRAFT_SHIELDS_MAX_COUNT * CRAFT_SHIELDS_INSTANCE_FLOATS);
    const outB = new Float32Array(outA.length);
    const viewNearZero = { ...emptyViewState(), s: 150, u: 0, h: 640 };
    const viewWrapped = { ...emptyViewState(), s: ring.circumferenceM + 150, u: 0, h: 640 };

    const countA = packCraftShieldsInto(ring, viewNearZero, 43_200, outA);
    const countB = packCraftShieldsInto(ring, viewWrapped, 43_200, outB);
    expect(countA).toBeGreaterThan(4);
    expect(countB).toBe(countA);
    for (let i = 0; i < countA * CRAFT_SHIELDS_INSTANCE_FLOATS; i++) {
      expect(Math.abs((outA[i] ?? 0) - (outB[i] ?? 0))).toBeLessThan(1e-3);
    }

    // Reactive player mounted boost emits player canopy dome at slot 0.
    const playerBoost: CraftTelemetry = {
      tier: 'ship',
      mounted: true,
      speedMps: 240,
      velS: 240,
      velU: 0,
      velH: -15,
      altAglM: 640,
      energy: 0.9,
      boostActive: true,
      overWater: false,
      grounded: false,
      airDensity: 0.85,
      effectiveG: 1.0,
      rollRad: 0,
      reducedMotion: false,
    };
    const countPlayer = packCraftShieldsInto(ring, viewNearZero, 43_200, outA, {
      playerCraft: playerBoost,
    });
    expect(countPlayer).toBeGreaterThan(1);
    expect(outA[13]).toBe(1); // isPlayerCanopy

    // Check Option B window-strip exclusion on capped O'Neill cylinder.
    const oneill = makeOptionBCylinder(3);
    const outC = new Float32Array(outA.length);
    const viewC = { ...emptyViewState(), s: 2500, u: 0, h: 80 };
    const countC = packCraftShieldsInto(oneill, viewC, 43_200, outC, { spawnChance: 1 });
    expect(countC).toBeGreaterThan(0);
    for (let k = 0; k < countC; k++) {
      const base = k * CRAFT_SHIELDS_INSTANCE_FLOATS;
      const noseDs = outC[base] ?? 0;
      const shellLen = outC[base + 3] ?? 0;
      const tailDirS = outC[base + 4] ?? 0;
      expect(isCraftShieldInOneillWindow(oneill, 2500 + noseDs)).toBe(false);
      expect(isCraftShieldInOneillWindow(oneill, 2500 + noseDs + tailDirS * shellLen * 0.5)).toBe(
        false,
      );
    }
  });

  it('fast-skips cleanly with 0 draws on vacuum, underground, wrecked, inactive, and zero viewport', async () => {
    const pass = createCraftShieldsPass();
    const { device, draws, makeCtx } = makeFakeDevice({ f16: true });
    await pass.init(device, debugRing());
    expect(pass.stats.usedF16).toBe(true);

    pass.encode(makeCtx());
    expect(draws.length).toBe(1);
    expect(draws[0]?.shared).toBe(true);
    expect(draws[0]?.vertCount).toBe(CRAFT_SHIELDS_VERTS_PER_INSTANCE);
    expect(pass.stats.lastCoalesced).toBe(true);

    const ring = debugRing();
    // Vacuum atmosphere skips with 0 draws
    pass.encode(
      makeCtx({
        ring: { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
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

  it('destroys buffers safely if destroy() races init() and meets Rule-9 pack budget', async () => {
    const fake = makeFakeDevice({ blockPipeline: true });
    const pass = createCraftShieldsPass();
    const initPromise = pass.init(fake.device, debugRing());
    pass.destroy();
    fake.releasePipeline();
    await initPromise;
    expect(fake.destroyed.length).toBe(2);

    const ring = debugRing();
    const view = { ...emptyViewState(), s: 42_000, u: 600, h: 640 };
    const out = new Float32Array(CRAFT_SHIELDS_MAX_COUNT * CRAFT_SHIELDS_INSTANCE_FLOATS);
    const budgetMs = 0.25;
    const budget = await measureBudget(
      () => {
        packCraftShieldsInto(ring, view, 43_200, out);
      },
      { rounds: 8, warmups: 2, pauseMs: 0 },
    );
    console.info(
      `[craft-shields-pack] raw=${budget.ms.toFixed(4)}ms norm=${budget.normalisedMs.toFixed(4)}ms (budget ${budgetMs}ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(budgetMs * 10);
  });
});
