// Node unit & determinism tests for `RimMeteorsPass` (`?flags=rim-meteors`, order 268).
import { emptyViewState, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import createRimMeteorsPass, {
  buildRimMeteorsShaderWgsl,
  flag,
  RIM_METEORS_SHADER_WGSL,
  RimMeteorsPass,
} from './pass.ts';
import {
  computeMeteorSkyGain,
  createRimMeteorsPackScratch,
  packRimMeteorsInto,
  RIM_METEOR_FROZEN_TIME_S,
  RIM_METEOR_INSTANCE_BYTES,
  RIM_METEOR_INSTANCE_FLOATS,
  RIM_METEOR_MAX_ACTIVE,
  RIM_METEORS_FLAG,
  RIM_METEORS_PASS_ORDER,
  rimMeteorsSkipReason,
} from './placement.ts';

function cylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-shielded',
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

function makeFakeDevice() {
  const draws: Array<{ vertexCount: number; instanceCount: number }> = [];
  let beginPassCount = 0;
  const makePassEncoder = () => ({
    setPipeline() {},
    setBindGroup() {},
    setViewport() {},
    setScissorRect() {},
    draw(vertexCount: number, instanceCount: number) {
      draws.push({ vertexCount, instanceCount });
    },
    end() {},
  });

  const device = {
    features: { has: () => false },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: (desc: GPUBufferDescriptor) => ({
      size: desc.size,
      destroy() {},
    }),
    createBindGroup: () => ({}),
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: () => {
      beginPassCount++;
      return makePassEncoder();
    },
  } as unknown as GPUCommandEncoder;

  return {
    device,
    encoder,
    draws,
    makePassEncoder,
    get beginPassCount() {
      return beginPassCount;
    },
  };
}

describe('RimMeteorsPass (Node)', () => {
  it('auto-discovers strictly behind ?flags=rim-meteors at order 268 (before sceneCopy)', () => {
    expect(flag).toBe(RIM_METEORS_FLAG);
    expect(RIM_METEORS_PASS_ORDER).toBe(PASS_ORDER.sceneCopy - 2);
    expect(RIM_METEORS_PASS_ORDER).toBeGreaterThan(260);
    expect(RIM_METEORS_PASS_ORDER).toBeLessThan(PASS_ORDER.sceneCopy);

    const all = discoverPasses();
    const entry = all.find((e) => e.id === 'rim-meteors');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe('rim-meteors');

    expect(enabledPasses(all, new Set()).some((e) => e.id === 'rim-meteors')).toBe(false);
    expect(
      enabledPasses(all, new Set([RIM_METEORS_FLAG])).some((e) => e.id === 'rim-meteors'),
    ).toBe(true);

    const pass = createRimMeteorsPass();
    expect(pass).toBeInstanceOf(RimMeteorsPass);
    expect(pass.order).toBe(RIM_METEORS_PASS_ORDER);
  });

  it('fast-skips closed O’Neill cylinders (ends === caps), airless/wrecked worlds, and bright midday with 0 draws', () => {
    const ring = debugRing();
    const cyl = cylinderRing();

    // Closed O'Neill cylinder hull shields interior even at midnight!
    expect(rimMeteorsSkipReason(cyl, 0.0, -0.5)).toBe('cylinder-shielded');

    // Airless & wrecked open rings skip cleanly.
    expect(
      rimMeteorsSkipReason(
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.01 } },
        0.0,
        -0.5,
      ),
    ).toBe('uninhabitable');
    expect(rimMeteorsSkipReason({ ...ring, condition: 'wrecked' }, 0.0, -0.5)).toBe(
      'uninhabitable',
    );

    // Bright midday (sunElev > 0.08 rad & sunVis > 0.25) skips cleanly.
    expect(rimMeteorsSkipReason(ring, 1.0, Math.sin(0.35))).toBe('daylight');
    expect(rimMeteorsSkipReason(ring, 0.9, Math.sin(0.1))).toBe('daylight');

    // Twilight (sunElev <= 0.08 rad), night, and shadow-square totality are active!
    expect(rimMeteorsSkipReason(ring, 0.8, Math.sin(0.03))).toBe('none');
    expect(rimMeteorsSkipReason(ring, 0.0, Math.sin(0.8))).toBe('none'); // shadow-square eclipse!
    expect(rimMeteorsSkipReason(ring, 0.0, -0.3)).toBe('none');

    expect(computeMeteorSkyGain(1.0, Math.sin(0.35))).toBe(0);
    expect(computeMeteorSkyGain(0.0, -0.3)).toBe(1);
    expect(computeMeteorSkyGain(0.0, Math.sin(0.8))).toBe(1);
  });

  it('packs deterministic upper-atmosphere meteors & grazing bolides within tiny VRAM budget', () => {
    const ring = debugRing();
    const sA = createRimMeteorsPackScratch();
    const sB = createRimMeteorsPackScratch();

    const countA = packRimMeteorsInto(ring, RIM_METEOR_FROZEN_TIME_S, 1.0, sA);
    const countB = packRimMeteorsInto(ring, RIM_METEOR_FROZEN_TIME_S, 1.0, sB);

    expect(countA).toBeGreaterThan(2);
    expect(countB).toBe(countA);
    for (let i = 0; i < countA * RIM_METEOR_INSTANCE_FLOATS; i++) {
      expect(sB.instances[i]).toBe(sA.instances[i]);
    }

    // Verify unit-length sky-hemisphere ray directions (z > 0) and positive radiance.
    for (let i = 0; i < countA; i++) {
      const o = i * RIM_METEOR_INSTANCE_FLOATS;
      const hx = sA.instances[o] ?? 0;
      const hy = sA.instances[o + 1] ?? 0;
      const hz = sA.instances[o + 2] ?? 0;
      expect(Math.hypot(hx, hy, hz)).toBeCloseTo(1, 4);
      expect(hz).toBeGreaterThan(0);

      const tx = sA.instances[o + 4] ?? 0;
      const ty = sA.instances[o + 5] ?? 0;
      const tz = sA.instances[o + 6] ?? 0;
      expect(Math.hypot(tx, ty, tz)).toBeCloseTo(1, 4);
      expect(tz).toBeGreaterThan(0);
      expect(sA.instances[o + 11] ?? 0).toBeGreaterThan(0);
    }

    expect(RIM_METEOR_MAX_ACTIVE * RIM_METEOR_INSTANCE_BYTES).toBeLessThan(4 * 1024);
  });

  it('enforces WGSL invariants: f16/f32 parity, zero pow(), zero derivatives, and reducedMotion freeze', () => {
    const f32Wgsl = RIM_METEORS_SHADER_WGSL;
    const f16Wgsl = buildRimMeteorsShaderWgsl(true);

    expect(f32Wgsl).toContain('alias rmf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias rmf16 = f16;');
    expect(f32Wgsl).toContain('rmParams.config.y');

    const bodyStart = f32Wgsl.indexOf('const RIBBON_UVS');
    expect(bodyStart).toBeGreaterThan(0);
    const bodyNoComments = f32Wgsl.slice(bodyStart).replace(/\/\/.*$/gm, '');
    expect(bodyNoComments).not.toMatch(/\bpow\s*\(/);
    expect(bodyNoComments).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
  });

  it('coalesces 1 draw into sharedColorPass, skips 0 draws on O’Neill & midday, and meets CPU budget', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      COPY_DST: 8,
      UNIFORM: 64,
      STORAGE: 128,
    });
    try {
      const ring = debugRing();
      const fake = makeFakeDevice();
      const pass = new RimMeteorsPass();
      await pass.init(fake.device, ring);

      const view = emptyViewState();
      view.h = 40;
      view.fovRad = 1.2;

      const sharedPassEncoder = fake.makePassEncoder() as unknown as GPURenderPassEncoder;
      const hifiCtx: HifiFrameContext = {
        device: fake.device,
        encoder: fake.encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: RIM_METEOR_FROZEN_TIME_S,
        dtS: 1 / 60,
        quality: 'high',
        width: 1920,
        height: 1080,
        sharedColorPass: { encoder: sharedPassEncoder, hasDepth: true, hasReadOnlyDepth: true },
        prepassRan: true,
      };

      // 1. O'Neill cylinder -> 0 draws (cylinder-shielded).
      pass.setRing(cylinderRing());
      pass.setDebugOverride({ sunVisible: 0.0, sunDirZ: -0.3 });
      pass.encode(hifiCtx);
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(pass.stats.lastSkippedReason).toBe('cylinder-shielded');

      // 2. Open ring midday -> 0 draws (daylight).
      pass.setRing(ring);
      pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.6 });
      pass.encode(hifiCtx);
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(pass.stats.lastSkippedReason).toBe('daylight');

      // 3. Open ring twilight/night -> 1 single coalesced draw into sharedColorPass.
      pass.setDebugOverride({ sunVisible: 0.0, sunDirZ: -0.25 });
      pass.encode(hifiCtx);
      expect(pass.stats.lastVisibleCount).toBeGreaterThan(2);
      expect(pass.stats.lastDrawCalls).toBe(1);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(fake.draws).toHaveLength(1);
      expect(fake.beginPassCount).toBe(0);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }

    // CPU packing budget: real target < 0.05 ms; 10x CI threshold = 0.5 ms.
    const ring = debugRing();
    const scratch = createRimMeteorsPackScratch();
    const bench = await measureBudget(() => {
      packRimMeteorsInto(ring, 18.5, 1.0, scratch);
    });
    console.log(
      `[rim-meteors] CPU pack: ms=${bench.ms.toFixed(4)} normalised=${bench.normalisedMs.toFixed(4)} (factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(0.5);
  });
});
