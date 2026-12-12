// Node unit & contract tests for Alpine & Glacial Wind-Sheared Snowfall Squall Curtains
// (`?flags=snow-squalls`, order 395).

import type { FrameContext, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  buildSnowSquallsShaderWgsl,
  createSnowSquallsPass,
  flag,
  SNOW_SQUALLS_SHADER_F16_WGSL,
  SNOW_SQUALLS_SHADER_WGSL,
  SnowSquallsPass,
} from './pass.ts';
import {
  classifySnowSquallsBiome,
  createSnowSquallsScratch,
  isSnowSquallsInOneillWindow,
  packSnowSquallsInto,
  SNOW_SQUALLS_FLAG,
  SNOW_SQUALLS_MAX_HDR_CAP,
  SNOW_SQUALLS_MAX_HIGH,
  SNOW_SQUALLS_MAX_LOW,
  SNOW_SQUALLS_PASS_ORDER,
  SNOW_SQUALLS_UNIFORM_BYTES,
  type SnowSquallsHeightSampler,
  type SnowSquallsViewInput,
  wrapSnowSquallsAbsS,
} from './placement.ts';

function makeRing(generator: string, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    ...overrides,
    atmosphere: {
      ...base.atmosphere,
      ...(overrides.atmosphere ?? {}),
    },
    generator,
  } as unknown as RingSpec;
}

function makeOneillRing(bands: number, generator = 'glacial-icecap-v1'): RingSpec {
  return makeRing(generator, {
    ends: 'caps',
    bands,
    radiusM: 4_000,
    widthM: 32_000,
    circumferenceM: Math.round(2 * Math.PI * 4_000),
  });
}

function makeView(overrides: Partial<SnowSquallsViewInput> = {}): SnowSquallsViewInput {
  return {
    ts0: 0,
    s: 1_400,
    u: 0,
    h: 120,
    yaw: 0,
    pitch: -0.05,
    fovRad: 1.2,
    ...overrides,
  };
}

const glacialRidgeSampler: SnowSquallsHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const worldS = ts0 * 16_384 + sOffsetM;
  return 60 + 80 * Math.sin(worldS * 0.015) * Math.cos(uM * 0.015);
};

const highAlpineSampler: SnowSquallsHeightSampler = () => 340;
const lowlandSampler: SnowSquallsHeightSampler = () => 40;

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
    view: SnowSquallsViewInput,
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

describe('snow-squalls pass & placement', () => {
  it('exports auto-discovery flag, unused order 395, and valid f32/f16 WGSL invariants', () => {
    expect(flag).toBe(SNOW_SQUALLS_FLAG);
    expect(flag).toBe('snow-squalls');
    expect(SNOW_SQUALLS_PASS_ORDER).toBe(395);
    expect(SNOW_SQUALLS_UNIFORM_BYTES).toBe(64);

    const pass = createSnowSquallsPass();
    expect(pass).toBeInstanceOf(SnowSquallsPass);
    expect(pass.name).toBe('snow-squalls');
    expect(pass.order).toBe(395);

    const f32 = SNOW_SQUALLS_SHADER_WGSL;
    const f16 = SNOW_SQUALLS_SHADER_F16_WGSL;
    expect(f16).toContain('enable f16;');
    expect(f32).not.toContain('enable f16;');
    expect(buildSnowSquallsShaderWgsl(true)).toBe(f16);
    expect(f32).toContain('cylinderCamRelPos(');
    expect(f32).not.toMatch(/\bpow\s*\(/);
    expect(f32).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
  });

  it('classifies polar/alpine/warm-arid generators and strictly excludes O’Neill Option B glass window strips (even 6 & odd 3 bands)', () => {
    expect(classifySnowSquallsBiome(makeRing('glacial-icecap-v1'))).toBe('polar-rich');
    expect(classifySnowSquallsBiome(makeRing('alpine-fjord-v1'))).toBe('polar-rich');
    expect(classifySnowSquallsBiome(makeRing('glacial-lagoons-v1'))).toBe('polar-rich');
    expect(classifySnowSquallsBiome(makeRing('ring-v1'))).toBe('alpine-selective');
    expect(classifySnowSquallsBiome(makeRing('oneill-banded-v1'))).toBe('alpine-selective');
    expect(classifySnowSquallsBiome(makeRing('desert-dunes-v1'))).toBe('warm-arid');
    expect(classifySnowSquallsBiome(makeRing('coral-atoll-v1'))).toBe('warm-arid');
    expect(classifySnowSquallsBiome(makeRing('salt-flats-v1'))).toBe('warm-arid');
    expect(classifySnowSquallsBiome(makeRing('mesa-buttes-v1'))).toBe('warm-arid');
    expect(classifySnowSquallsBiome(makeRing('volcanic-caldera-v1'))).toBe('warm-arid');

    for (const bands of [6, 3]) {
      const cyl = makeOneillRing(bands);
      const circ = cyl.circumferenceM;
      // Middle of Land Strip 1 (sNorm = 1/12 => phase = 0.25 < 0.5) -> safe.
      expect(isSnowSquallsInOneillWindow(cyl, circ * (1 / 12), 30)).toBe(false);
      // Middle of Window Strip 1 (sNorm = 3/12 => phase = 0.75 >= 0.5) -> excluded.
      expect(isSnowSquallsInOneillWindow(cyl, circ * (3 / 12), 30)).toBe(true);
      // Near land/window boundary within 1.5% + halfWidthM margin -> excluded.
      expect(isSnowSquallsInOneillWindow(cyl, circ * (0.5 / 3 - 0.002), 30)).toBe(true);
    }
  });

  it('enforces all strict 0-draw skip gates (disabled, warm-arid, vacuum, wrecked, no-squalls, zero-viewport)', async () => {
    const gpu = createFakeGpu();
    const glacialRing = makeRing('glacial-icecap-v1');
    const pass = createSnowSquallsPass({ heightSampler: glacialRidgeSampler });
    await pass.init(gpu.device, glacialRing);

    const view = makeView();

    // 1. Disabled
    pass.setActive(false);
    pass.encode(gpu.makeCtx(glacialRing, view));
    expect(pass.lastSkipReason).toBe('disabled');
    expect(pass.lastDrawCalls).toBe(0);
    pass.setActive(true);

    // 2. Warm / arid generators
    for (const gen of [
      'desert-dunes-v1',
      'coral-atoll-v1',
      'salt-flats-v1',
      'mesa-buttes-v1',
      'volcanic-caldera-v1',
    ]) {
      pass.encode(gpu.makeCtx(makeRing(gen), view));
      expect(pass.lastSkipReason).toBe('warm-arid');
      expect(pass.lastDrawCalls).toBe(0);
    }

    // 3. Vacuum (density <= 0.02)
    pass.encode(
      gpu.makeCtx(
        makeRing('glacial-icecap-v1', {
          atmosphere: { ...glacialRing.atmosphere, density: 0.01 },
        }),
        view,
      ),
    );
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(pass.lastDrawCalls).toBe(0);

    // 4. Wrecked
    const wreckedRing = { ...glacialRing, condition: 'wrecked' } as unknown as RingSpec;
    pass.encode(gpu.makeCtx(wreckedRing, view));
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(pass.lastDrawCalls).toBe(0);

    // 5. Alpine-selective on lowland (< 220 m) -> no-squalls
    pass.setHeightSampler(lowlandSampler);
    pass.encode(gpu.makeCtx(makeRing('ring-v1'), view));
    expect(pass.lastSkipReason).toBe('no-squalls');
    expect(pass.lastDrawCalls).toBe(0);
    pass.setHeightSampler(glacialRidgeSampler);

    // 6. Zero viewport
    pass.encode(gpu.makeCtx(glacialRing, view, { width: 0, height: 720 }));
    expect(pass.lastSkipReason).toBe('zero-viewport');
    expect(pass.lastDrawCalls).toBe(0);

    expect(gpu.writes.length).toBe(0);
    expect(gpu.draws.length).toBe(0);

    pass.destroy();
    expect(gpu.destroyedBuffers).toBe(2);
  });

  it('uses warm-frame 0-probe cache, activates alpine-selective on peaks >= 220 m, freezes 0-byte under reducedMotion, and coalesces with HiFi-TAA dynres viewport', async () => {
    const gpu = createFakeGpu();
    const ring = makeRing('glacial-icecap-v1');
    const pass = createSnowSquallsPass({
      reducedMotion: true,
      heightSampler: glacialRidgeSampler,
    });
    await pass.init(gpu.device, ring);
    expect(pass.usingF16).toBe(true);

    const view = makeView();
    pass.setDebugOverride({ sunElevRad: 0.42 });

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
    expect(pass.lastSquallCount).toBeGreaterThan(0);
    expect(pass.lastSquallCount).toBeLessThanOrEqual(SNOW_SQUALLS_MAX_HIGH);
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
    expect(pass.lastUploadedBytes).toBe(0);
    expect(gpu.writes.length).toBe(2);
    const u0 = gpu.writes[0];
    expect(u0).toBeDefined();
    if (!u0) return;
    expect(u0.data[2]).toBe(0); // animTimeS === 0
    expect(u0.data[3]).toBe(0); // motionScale === 0
    expect(u0.data[5]).toBeCloseTo(SNOW_SQUALLS_MAX_HDR_CAP, 5);

    // Alpine-selective activates on high peaks >= 220 m, low quality caps <= 32, standalone fallback on depthless with dynres viewport.
    pass.setReducedMotion(false);
    pass.setHeightSampler(highAlpineSampler);
    pass.encode(
      gpu.makeCtx(makeRing('ring-v1'), view, {
        width: 1280,
        height: 720,
        internalWidth: 640,
        internalHeight: 360,
        quality: 'low',
        shared: 'depthless',
        timeS: 30,
      }),
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastBiomeMode).toBe('alpine-selective');
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastSquallCount).toBeLessThanOrEqual(SNOW_SQUALLS_MAX_LOW);
    expect(gpu.viewports[2]).toEqual({ w: 640, h: 360 });

    pass.destroy();
  });

  it('meets warm CPU squall packing budget (< 0.05 ms target, 0.5 ms Rule-9 10x cap)', async () => {
    const ring = makeRing('glacial-icecap-v1');
    const view = makeView();
    const scratch = createSnowSquallsScratch();

    packSnowSquallsInto(
      ring,
      view,
      10,
      1920,
      1080,
      true,
      false,
      true,
      glacialRidgeSampler,
      null,
      scratch,
      false,
    );

    const { normalisedMs } = await measureBudget(() => {
      for (let i = 0; i < 64; i++) {
        packSnowSquallsInto(
          ring,
          view,
          10 + i * 0.016,
          1920,
          1080,
          true,
          false,
          true,
          glacialRidgeSampler,
          null,
          scratch,
          false,
        );
      }
    });
    const perFrameMs = normalisedMs / 64;
    // Real budget: < 0.05 ms/frame; Rule-9 test cap: 10x = 0.50 ms/frame.
    console.info(`cpu.snow-squalls warm packSnowSquallsInto = ${perFrameMs.toFixed(4)} ms/frame`);
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('guards missing standalone encoder or colorView before writeBuffer and supports sync createRenderPipeline', async () => {
    const gpu = createFakeGpu();
    const deviceWithoutAsync = {
      ...gpu.device,
      createRenderPipelineAsync: undefined,
    } as unknown as GPUDevice;
    const ring = makeRing('glacial-icecap-v1');
    const pass = createSnowSquallsPass({ heightSampler: glacialRidgeSampler });
    await pass.init(deviceWithoutAsync, ring);

    const view = makeView();
    const missingPassCtx = {
      ...gpu.makeCtx(ring, view, { shared: 'depthless' }),
      encoder: {} as unknown as GPUCommandEncoder,
    } as unknown as HifiFrameContext;
    pass.encode(missingPassCtx);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(pass.lastDrawCalls).toBe(0);
    expect(gpu.writes.length).toBe(0);

    const missingColorCtx = {
      ...gpu.makeCtx(ring, view, { shared: 'none' }),
      colorView: undefined as unknown as GPUTextureView,
    } as unknown as HifiFrameContext;
    pass.encode(missingColorCtx);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(gpu.writes.length).toBe(0);

    pass.destroy();
    pass.encode(gpu.makeCtx(ring, view));
    expect(pass.lastSkipReason).toBe('uninitialized');
  });

  it('hardens wrapSnowSquallsAbsS at ts0=1e305, trimmed mixed-case generator & wrecked, Metal-3 HDR cap, f16->f32 fallback, and 0-byte upload dedup', async () => {
    const ring = makeRing('glacial-icecap-v1');
    const circ = ring.circumferenceM;

    const hugeWrapped = wrapSnowSquallsAbsS({ ts0: 1e305, s: 64.5 }, circ);
    expect(Number.isFinite(hugeWrapped)).toBe(true);
    expect(hugeWrapped).toBeGreaterThanOrEqual(0);
    expect(hugeWrapped).toBeLessThan(circ);
    expect(Object.is(wrapSnowSquallsAbsS({ ts0: 0, s: -0 }, circ), 0)).toBe(true);

    expect(classifySnowSquallsBiome(makeRing('  Glacial-Icecap-V1  '))).toBe('polar-rich');
    expect(classifySnowSquallsBiome(makeRing('  DESERT-DUNES-V1 '))).toBe('warm-arid');
    expect(isSnowSquallsInOneillWindow(ring, Number.NaN, 30)).toBe(false);

    const scratch = createSnowSquallsScratch();
    const wreckedRes = packSnowSquallsInto(
      { ...ring, condition: '  WRecked ' } as unknown as RingSpec,
      makeView(),
      10,
      1280,
      720,
      true,
      false,
      true,
      glacialRidgeSampler,
      null,
      scratch,
      false,
    );
    expect(wreckedRes.reason).toBe('wrecked');

    // Static Metal-3 WGSL safety: offscreen cull, clampSnowSquallsHdr, zero self-equality/discard.
    for (const src of [SNOW_SQUALLS_SHADER_WGSL, SNOW_SQUALLS_SHADER_F16_WGSL]) {
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).toContain('fn clampSnowSquallsHdr');
      expect(src).toContain('cap / max(peak, 1e-6)');
      expect(src).not.toContain('discard;');
      expect(src).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);
    }

    // shader-f16 -> f32 compile fallback & 0-byte steady-state reducedMotion upload dedup without debug override!
    const gpu = createFakeGpu();
    const compiledCodes: string[] = [];
    let attempt = 0;
    const fallbackDevice = {
      ...gpu.device,
      createShaderModule: ({ code }: { code: string }) => {
        compiledCodes.push(code);
        return {};
      },
      createRenderPipelineAsync: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('simulated-f16-compile-failure');
        return {};
      },
      createRenderPipeline: () => {
        if (attempt === 1) throw new Error('simulated-f16-sync-failure');
        return {};
      },
    } as unknown as GPUDevice;

    const pass = createSnowSquallsPass({
      reducedMotion: true,
      heightSampler: glacialRidgeSampler,
    });
    await pass.init(fallbackDevice, ring);
    expect(pass.usingF16).toBe(false);
    expect(compiledCodes.length).toBe(2);
    expect(compiledCodes[0]).toContain('enable f16;');
    expect(compiledCodes[1]).not.toContain('enable f16;');

    const hugeView = makeView({ ts0: 1e305 });
    pass.encode(gpu.makeCtx(ring, hugeView, { shared: 'readonly-depth', timeS: 10 }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);

    gpu.writes.length = 0;
    pass.encode(gpu.makeCtx(ring, hugeView, { shared: 'readonly-depth', timeS: 999 }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(gpu.writes.length).toBe(0);
    pass.destroy();
  });
});
