// Node unit & determinism tests for `RimMeteorsPass` (`?flags=rim-meteors`, order 268).
import { emptyViewState, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import createRimMeteorsPass, {
  buildRimMeteorsShaderWgsl,
  flag,
  RIM_METEORS_SHADER_F16_WGSL,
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
  wrapRimMeteorsAbsS,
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

function makeFakeDevice(opts: { hasF16?: boolean; failF16Compile?: boolean } = {}) {
  const draws: Array<{ vertexCount: number; instanceCount: number }> = [];
  const viewports: Array<[number, number, number, number]> = [];
  let writeCount = 0;
  let beginPassCount = 0;
  const makePassEncoder = () => ({
    setPipeline() {},
    setBindGroup() {},
    setViewport(x: number, y: number, w: number, h: number) {
      viewports.push([x, y, w, h]);
    },
    setScissorRect() {},
    draw(vertexCount: number, instanceCount: number) {
      draws.push({ vertexCount, instanceCount });
    },
    end() {},
  });

  const device = {
    features: { has: (feat: string) => feat === 'shader-f16' && Boolean(opts.hasF16) },
    createShaderModule: (desc: { code?: string }) => {
      if (opts.failF16Compile && desc.code?.includes('enable f16;')) {
        throw new Error('simulated f16 compile failure');
      }
      return {};
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: (desc: GPUBufferDescriptor) => ({
      size: desc.size,
      destroy() {},
    }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer() {
        writeCount++;
      },
    },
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
    viewports,
    makePassEncoder,
    get writeCount() {
      return writeCount;
    },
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

    const all = [{ id: 'rim-meteors', module: localPassModule }] satisfies PassEntry[];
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
    expect(
      rimMeteorsSkipReason({ ...ring, condition: ' WRECKED ' as RingSpec['condition'] }, 0.0, -0.5),
    ).toBe('uninhabitable');

    // Overflow-safe along-ring wrap stays finite at ts0 = 1e305 and normalizes -0 -> 0.
    const wrappedHuge = wrapRimMeteorsAbsS({ ts0: 1e305, s: 250 }, ring.circumferenceM);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapRimMeteorsAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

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

    // Extreme timestamp (1e305) never produces NaN/Inf in packed meteor instances.
    const sExtreme = createRimMeteorsPackScratch();
    const countExtreme = packRimMeteorsInto(ring, 1e305, 1.0, sExtreme);
    for (let i = 0; i < countExtreme * RIM_METEOR_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(sExtreme.instances[i])).toBe(true);
    }
  });

  it('enforces WGSL invariants: f16/f32 parity, zero discard, zero self-equality, zero pow(), zero derivatives, and reducedMotion freeze', () => {
    const f32Wgsl = RIM_METEORS_SHADER_WGSL;
    const f16Wgsl = buildRimMeteorsShaderWgsl(true);
    expect(f16Wgsl).toBe(RIM_METEORS_SHADER_F16_WGSL);

    expect(f32Wgsl).toContain('alias rmf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias rmf16 = f16;');
    expect(f32Wgsl).toContain('rmParams.config.y');
    expect(f32Wgsl).toContain('fn clampRimMeteorHdr(');

    const bodyStart = f32Wgsl.indexOf('const RIBBON_UVS');
    expect(bodyStart).toBeGreaterThan(0);
    const bodyNoComments = f32Wgsl.slice(bodyStart).replace(/\/\/.*$/gm, '');
    expect(bodyNoComments).not.toMatch(/\bpow\s*\(/);
    expect(bodyNoComments).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
    expect(bodyNoComments).not.toMatch(/\bdiscard\s*;/);
    expect(bodyNoComments).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
  });

  it('coalesces 1 draw into sharedColorPass, supports shader-f16 fallback & 0-byte reducedMotion dedup, skips 0 draws on O’Neill & midday, and meets CPU budget', async () => {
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
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(0);
    expect(fake.draws).toHaveLength(1);
    expect(fake.beginPassCount).toBe(0);

    // 4. Coalesces on hasReadOnlyDepth-only shared pass AND skips GPU uploads under reducedMotion.
    pass.setReducedMotion(true);
    const readOnlyCtx: HifiFrameContext = {
      ...hifiCtx,
      timeS: 10,
      sharedColorPass: { encoder: sharedPassEncoder, hasDepth: false, hasReadOnlyDepth: true },
    };
    pass.encode(readOnlyCtx);
    expect(pass.stats.lastCoalesced).toBe(true);
    const writesAfterFirstFrozen = fake.writeCount;
    pass.encode({ ...readOnlyCtx, timeS: 95 });
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(fake.writeCount).toBe(writesAfterFirstFrozen);
    pass.setReducedMotion(false);

    // 5. Missing standalone targets skips cleanly BEFORE writeBuffer.
    const writesBeforeMissing = fake.writeCount;
    const missingTargetCtx = {
      ...hifiCtx,
      timeS: 25,
      sharedColorPass: undefined,
      colorView: undefined,
    } as unknown as HifiFrameContext;
    pass.encode(missingTargetCtx);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(fake.writeCount).toBe(writesBeforeMissing);

    // 6. Standalone fallback applies unified viewport/scissor.
    const vpBeforeStandalone = fake.viewports.length;
    const standaloneCtx: HifiFrameContext = { ...hifiCtx, sharedColorPass: undefined };
    pass.encode(standaloneCtx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(fake.beginPassCount).toBe(1);
    expect(fake.viewports.length).toBe(vpBeforeStandalone + 1);
    expect(fake.viewports[fake.viewports.length - 1]).toEqual([0, 0, 1920, 1080]);

    // 7. shader-f16 -> f32 compile fallback degrades cleanly.
    const fallbackFake = makeFakeDevice({ hasF16: true, failF16Compile: true });
    const fallbackPass = new RimMeteorsPass();
    await fallbackPass.init(fallbackFake.device, ring);
    expect(fallbackPass.usedF16).toBe(false);
    expect(fallbackPass.stats.lastUsedF16).toBe(false);
    fallbackPass.destroy();

    pass.destroy();
    expect(pass.stats.lastUploadedBytes).toBe(0);

    // CPU packing budget: real target < 0.05 ms; 10x CI threshold = 0.5 ms.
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
