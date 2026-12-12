// Node unit & contract tests for Volcanic Caldera Magma-Fissure & Vent Glow (`?flags=caldera-glow`, order 392).

import type { FrameContext, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  buildCalderaGlowShaderWgsl,
  CALDERA_GLOW_SHADER_F16_WGSL,
  CALDERA_GLOW_SHADER_WGSL,
  CalderaGlowPass,
  createCalderaGlowPass,
  flag,
} from './pass.ts';
import {
  CALDERA_GLOW_FLAG,
  CALDERA_GLOW_MAX_HDR_CAP,
  CALDERA_GLOW_MAX_VENTS_HIGH,
  CALDERA_GLOW_MAX_VENTS_LOW,
  CALDERA_GLOW_PASS_ORDER,
  CALDERA_GLOW_UNIFORM_BYTES,
  type CalderaGlowHeightSampler,
  type CalderaGlowViewInput,
  calderaGlowOneillBandPairCount,
  classifyCalderaGlowBiome,
  createCalderaGlowScratch,
  isCalderaGlowInOneillWindow,
  packCalderaGlowInto,
  wrapCalderaGlowAbsS,
} from './placement.ts';

function makeRing(generator: string, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    ...overrides,
    generator,
  } as unknown as RingSpec;
}

function makeOneillRing(bands: number, generator = 'volcanic-caldera-v1'): RingSpec {
  return makeRing(generator, {
    ends: 'caps',
    bands,
    radiusM: 4_000,
    widthM: 32_000,
    circumferenceM: Math.round(2 * Math.PI * 4_000),
  });
}

function makeView(overrides: Partial<CalderaGlowViewInput> = {}): CalderaGlowViewInput {
  return {
    ts0: 0,
    s: 1_200,
    u: 0,
    h: 95,
    yaw: 0,
    pitch: -0.1,
    fovRad: 1.2,
    ...overrides,
  };
}

// Deterministic rugged volcanic caldera height sampler with crater floors & rim relief.
const volcanicCalderaSampler: CalderaGlowHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const worldS = ts0 * 16_384 + sOffsetM;
  const craterBowl = 48 + 26 * Math.sin(worldS * 0.035) * Math.cos(uM * 0.035);
  const fissureTrough = 12 * Math.cos((worldS - uM) * 0.08);
  return craterBowl + fissureTrough;
};

const flatOceanSampler: CalderaGlowHeightSampler = () => -20;

function createFakeGpu() {
  const writes: Array<{ size: number; data: Float32Array }> = [];
  const draws: Array<{ vertices: number; instances: number; coalesced: boolean }> = [];
  const viewports: Array<{ w: number; h: number }> = [];
  let destroyedBuffers = 0;

  const device = {
    features: { has: (feat: string) => feat === 'shader-f16' },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createRenderPipeline: () => ({}),
    createBuffer: (desc: { size: number }) => ({
      size: desc.size,
      destroy: () => {
        destroyedBuffers++;
      },
    }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: (
        _buf: unknown,
        _offset: number,
        src: ArrayBuffer,
        byteOffset: number,
        size: number,
      ) => {
        writes.push({ size, data: new Float32Array(src.slice(byteOffset, byteOffset + size)) });
      },
    },
  } as unknown as GPUDevice;

  const makeCtx = (
    ring: RingSpec,
    view: CalderaGlowViewInput,
    opts: {
      width?: number;
      height?: number;
      internalWidth?: number;
      internalHeight?: number;
      quality?: 'low' | 'high';
      shared?: 'none' | 'depth' | 'readonly-depth' | 'depthless';
      timeS?: number;
    } = {},
  ): FrameContext => {
    const sharedMode = opts.shared ?? 'none';
    const sharedEnc = {
      setViewport: (_x: number, _y: number, w: number, h: number) => {
        viewports.push({ w, h });
      },
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: (vertices: number, instances = 1) => {
        draws.push({ vertices, instances, coalesced: true });
      },
    } as unknown as GPURenderPassEncoder;

    const sharedColorPass =
      sharedMode === 'none'
        ? undefined
        : {
            encoder: sharedEnc,
            hasDepth: sharedMode === 'depth' || sharedMode === 'readonly-depth',
            hasReadOnlyDepth: sharedMode === 'readonly-depth',
          };

    return {
      ring,
      view: { ...view, timeS: opts.timeS ?? 12 },
      timeS: opts.timeS ?? 12,
      width: opts.width ?? 1280,
      height: opts.height ?? 720,
      quality: opts.quality ?? 'high',
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      encoder: {
        beginRenderPass: () => ({
          setViewport: (_x: number, _y: number, w: number, h: number) => {
            viewports.push({ w, h });
          },
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: (vertices: number, instances = 1) => {
            draws.push({ vertices, instances, coalesced: false });
          },
          end: () => {},
        }),
      } as unknown as GPUCommandEncoder,
      sharedColorPass,
      targets:
        opts.internalWidth !== undefined && opts.internalHeight !== undefined
          ? { internalWidth: opts.internalWidth, internalHeight: opts.internalHeight }
          : undefined,
    } as unknown as HifiFrameContext;
  };

  return {
    device,
    makeCtx,
    writes,
    draws,
    viewports,
    get destroyedBuffers() {
      return destroyedBuffers;
    },
  };
}

describe('caldera-glow pass & placement', () => {
  it('exports auto-discovery flag, unused order 392, and valid f32/f16 WGSL invariants', () => {
    expect(flag).toBe(CALDERA_GLOW_FLAG);
    expect(flag).toBe('caldera-glow');
    expect(CALDERA_GLOW_PASS_ORDER).toBe(392);
    expect(CALDERA_GLOW_UNIFORM_BYTES).toBe(64);

    const pass = createCalderaGlowPass();
    expect(pass).toBeInstanceOf(CalderaGlowPass);
    expect(pass.name).toBe('caldera-glow');
    expect(pass.order).toBe(392);

    const f32 = CALDERA_GLOW_SHADER_WGSL;
    const f16 = CALDERA_GLOW_SHADER_F16_WGSL;
    expect(f16).toContain('enable f16;');
    expect(f32).not.toContain('enable f16;');
    expect(buildCalderaGlowShaderWgsl(true)).toBe(f16);
    expect(f32).toContain('cylinderCamRelPos(');
    expect(f32).toContain('exp2(');
    expect(f32).toContain('fn clampCalderaGlowHdr(');
    expect(f32).toContain('safeCap / max(peak, 1e-6)');
    expect(f32).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
    expect(f32).not.toContain('vec4<f32>(0.0, 0.0, 2.0, 1.0)');
    expect(f32).not.toMatch(/\bdiscard\b/i);
    expect(f32).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
    expect(f32).not.toMatch(/\bpow\s*\(/);
    expect(f32).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
  });

  it('classifies volcanic generators accurately and strictly excludes O’Neill Option B glass window strips (even 6 & odd 3 bands)', () => {
    expect(classifyCalderaGlowBiome(makeRing('volcanic-caldera-v1'))).toBe('volcanic-rich');
    expect(classifyCalderaGlowBiome(makeRing('basalt-columns-v1'))).toBe('fissure-selective');
    expect(classifyCalderaGlowBiome(makeRing('canyon-rift-v1'))).toBe('fissure-selective');
    expect(classifyCalderaGlowBiome(makeRing('glacial-icecap-v1'))).toBe('non-volcanic');
    expect(classifyCalderaGlowBiome(makeRing('coral-atoll-v1'))).toBe('non-volcanic');
    expect(classifyCalderaGlowBiome(makeRing('salt-flats-v1'))).toBe('non-volcanic');
    expect(classifyCalderaGlowBiome(makeRing('desert-dunes-v1'))).toBe('non-volcanic');
    expect(classifyCalderaGlowBiome(makeRing('ring-v1'))).toBe('non-volcanic');

    // Both even 6 bands and odd 3 bands normalize to 3 land + 3 window strips (60 deg each).
    for (const bands of [6, 3]) {
      const cyl = makeOneillRing(bands);
      const circ = cyl.circumferenceM;
      // Middle of Land Strip 1 (sNorm = 1/12 => phase = 0.25 < 0.5) -> safe.
      expect(isCalderaGlowInOneillWindow(cyl, circ * (1 / 12), 20)).toBe(false);
      // Middle of Window Strip 1 (sNorm = 3/12 => phase = 0.75 >= 0.5) -> excluded.
      expect(isCalderaGlowInOneillWindow(cyl, circ * (3 / 12), 20)).toBe(true);
      // Near land/window boundary within 1.5% margin -> excluded!
      expect(isCalderaGlowInOneillWindow(cyl, circ * (0.5 / 3 - 0.002), 20)).toBe(true);
    }

    // Defaulted `oneill-banded-v1` (bands omitted) resolves to 3 pairs, caps at 12, Option A -> 0
    const defaultedBanded = makeOneillRing(6, 'oneill-banded-v1');
    expect(calderaGlowOneillBandPairCount({ ...defaultedBanded, bands: undefined })).toBe(3);
    expect(calderaGlowOneillBandPairCount(makeOneillRing(30))).toBe(12);
    expect(calderaGlowOneillBandPairCount(makeOneillRing(1))).toBe(0);

    // Overflow-safe wrapCalderaGlowAbsS stays finite at extreme ts0 and normalizes -0 -> 0
    const circ = makeRing('volcanic-caldera-v1').circumferenceM;
    const extremeS = wrapCalderaGlowAbsS({ ts0: 1e305, s: 42.5 }, circ);
    expect(Number.isFinite(extremeS)).toBe(true);
    expect(extremeS).toBeGreaterThanOrEqual(0);
    expect(extremeS).toBeLessThan(circ);
    expect(Object.is(wrapCalderaGlowAbsS({ ts0: 0, s: -0 }, circ), 0)).toBe(true);
  });

  it('enforces all strict 0-draw skip gates (disabled, non-volcanic, high-noon, wrecked, no-vents, zero-viewport)', async () => {
    const gpu = createFakeGpu();
    const volcanicRing = makeRing('volcanic-caldera-v1');
    const pass = createCalderaGlowPass({ heightSampler: volcanicCalderaSampler });
    await pass.init(gpu.device, volcanicRing);

    const view = makeView();

    // 1. Disabled
    pass.setActive(false);
    pass.setDebugOverride({ sunElevRad: -0.25 });
    pass.encode(gpu.makeCtx(volcanicRing, view));
    expect(pass.lastSkipReason).toBe('disabled');
    expect(pass.lastDrawCalls).toBe(0);
    pass.setActive(true);

    // 2. Non-volcanic generators
    for (const gen of [
      'glacial-icecap-v1',
      'coral-atoll-v1',
      'salt-flats-v1',
      'desert-dunes-v1',
      'ring-v1',
    ]) {
      pass.encode(gpu.makeCtx(makeRing(gen), view));
      expect(pass.lastSkipReason).toBe('non-volcanic');
      expect(pass.lastDrawCalls).toBe(0);
    }

    // 3. High noon (sunElevRad > 0.25)
    pass.setDebugOverride({ sunElevRad: 0.65 });
    pass.encode(gpu.makeCtx(volcanicRing, view));
    expect(pass.lastSkipReason).toBe('high-noon');
    expect(pass.lastDrawCalls).toBe(0);

    // 4. Wrecked (trimmed case-insensitive)
    pass.setDebugOverride({ sunElevRad: -0.25 });
    const wreckedRing = { ...volcanicRing, condition: '  WReCkEd  ' } as unknown as RingSpec;
    pass.encode(gpu.makeCtx(wreckedRing, view));
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    // 5. No vents (flat underwater basin)
    pass.setHeightSampler(flatOceanSampler);
    pass.encode(gpu.makeCtx(volcanicRing, view));
    expect(pass.lastSkipReason).toBe('no-vents');
    expect(pass.lastDrawCalls).toBe(0);
    pass.setHeightSampler(volcanicCalderaSampler);

    // 6. Zero viewport & missing beginRenderPass on non-coalesced encoder
    pass.encode(gpu.makeCtx(volcanicRing, view, { width: 0, height: 720 }));
    expect(pass.lastSkipReason).toBe('zero-viewport');
    expect(pass.lastDrawCalls).toBe(0);

    const incompleteCtx = gpu.makeCtx(volcanicRing, view, { shared: 'depthless' });
    (incompleteCtx as { encoder: unknown }).encoder = {};
    pass.encode(incompleteCtx);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastDrawCalls).toBe(0);

    expect(gpu.writes.length).toBe(0);
    expect(gpu.draws.length).toBe(0);

    pass.destroy();
    expect(gpu.destroyedBuffers).toBe(2);
  });

  it('uses warm-frame 0-probe cache, caps high/low vent counts, freezes 0-byte under reducedMotion, and coalesces with HiFi-TAA dynres viewport', async () => {
    const gpu = createFakeGpu();
    const ring = makeRing('volcanic-caldera-v1');
    const pass = createCalderaGlowPass({
      reducedMotion: true,
      heightSampler: volcanicCalderaSampler,
    });
    await pass.init(gpu.device, ring);
    expect(pass.usingF16).toBe(true);

    pass.setDebugOverride({ sunElevRad: -0.3 });
    const view = makeView();

    // Cold frame populates cache; warm frame hits 0-probe cache with byte-identical uniforms across +500 s.
    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1920,
        height: 1080,
        internalWidth: 960,
        internalHeight: 540,
        quality: 'high',
        shared: 'readonly-depth',
        timeS: 10,
      }),
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastCacheHit).toBe(false);
    expect(pass.lastProbes).toBeGreaterThan(0);
    expect(pass.lastVentCount).toBeGreaterThan(0);
    expect(pass.lastVentCount).toBeLessThanOrEqual(CALDERA_GLOW_MAX_VENTS_HIGH);
    expect(gpu.viewports[0]).toEqual({ w: 960, h: 540 });

    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1920,
        height: 1080,
        internalWidth: 960,
        internalHeight: 540,
        quality: 'high',
        shared: 'readonly-depth',
        timeS: 510,
      }),
    );
    expect(pass.lastCacheHit).toBe(true);
    expect(pass.lastProbes).toBe(0);
    // Second steady-state reducedMotion frame skips redundant uniform+storage uploads (0 bytes)!
    expect(pass.lastUploadedBytes).toBe(0);
    expect(gpu.writes.length).toBe(2);
    const u0 = gpu.writes[0];
    expect(u0).toBeDefined();
    if (!u0) return;
    expect(u0.data[2]).toBe(0); // animTimeS === 0
    expect(u0.data[3]).toBe(0); // motionScale === 0
    expect(u0.data[5]).toBeCloseTo(CALDERA_GLOW_MAX_HDR_CAP, 5);

    // Low quality cap <= 32 and standalone fallback with HiFi-TAA dynres viewport when shared pass is depthless.
    pass.setReducedMotion(false);
    pass.encode(
      gpu.makeCtx(ring, view, {
        width: 1280,
        height: 720,
        internalWidth: 640,
        internalHeight: 360,
        quality: 'low',
        shared: 'depthless',
        timeS: 25,
      }),
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(pass.lastVentCount).toBeLessThanOrEqual(CALDERA_GLOW_MAX_VENTS_LOW);
    expect(gpu.viewports[2]).toEqual({ w: 640, h: 360 });

    pass.destroy();

    // shader-f16 compile failure falls back cleanly to f32, and async pipeline rejection falls back to sync
    const fbLabels: string[] = [];
    const fbDevice = {
      features: { has: (feat: string) => feat === 'shader-f16' },
      createShaderModule: (d: { label?: string }) => {
        fbLabels.push(d.label ?? '');
        if (d.label?.includes('.f16')) throw new Error('simulated f16 compile fail');
        return {};
      },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () => Promise.reject(new Error('simulated async fail')),
      createRenderPipeline: () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;
    const fbPass = createCalderaGlowPass();
    await fbPass.init(fbDevice, ring);
    expect(fbPass.usingF16).toBe(false);
    expect(fbLabels).toContain('caldera-glow.f16');
    expect(fbLabels).toContain('caldera-glow');
    fbPass.destroy();
  });

  it('meets warm CPU vent packing budget (< 0.05 ms target, 0.5 ms Rule-9 10x cap)', async () => {
    const ring = makeRing('volcanic-caldera-v1');
    const view = makeView();
    const scratch = createCalderaGlowScratch();
    const override = { sunElevRad: -0.3 };

    // Warm cache once.
    packCalderaGlowInto(
      ring,
      view,
      10,
      1920,
      1080,
      true,
      false,
      true,
      volcanicCalderaSampler,
      override,
      scratch,
      false,
    );

    const { normalisedMs } = await measureBudget(() => {
      for (let i = 0; i < 64; i++) {
        packCalderaGlowInto(
          ring,
          view,
          10 + i * 0.016,
          1920,
          1080,
          true,
          false,
          true,
          volcanicCalderaSampler,
          override,
          scratch,
          false,
        );
      }
    });
    const perFrameMs = normalisedMs / 64;
    // Real budget: < 0.05 ms/frame; Rule-9 test cap: 10x = 0.50 ms/frame.
    console.info(`cpu.caldera-glow warm packCalderaGlowInto = ${perFrameMs.toFixed(4)} ms/frame`);
    expect(perFrameMs).toBeLessThan(0.5);
  });
});
