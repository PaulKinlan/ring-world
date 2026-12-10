// Unit, lifecycle, fast-skip, WGSL contract, and Rule-9 CPU budget tests for ShoreGlowPass (`?flags=shore-glow`).
import { type FrameContext, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { ONEILL_CYLINDER_PRESETS } from '../sky/oneill.ts';
import {
  computeShoreGlowNightStrength,
  isShoreGlowOnOneillWindow,
  packShoreGlowUniforms,
  shoreGlowHueAccent,
  shoreGlowOneillBandPairCount,
  shoreGlowSeedUnit,
  shouldSkipShoreGlow,
  wrapShoreGlowAbsS,
} from './model.ts';
import createShoreGlowPass, {
  buildShoreGlowShaderWgsl,
  flag,
  SHORE_GLOW_PASS_ORDER,
  SHORE_GLOW_SHADER_F16_WGSL,
  SHORE_GLOW_SHADER_WGSL,
  type ShoreGlowPass,
} from './pass.ts';
import {
  SHORE_GLOW_FLAG,
  SHORE_GLOW_HDR_CAP,
  SHORE_GLOW_MAX_ALT_M,
  SHORE_GLOW_MAX_LUMA,
  SHORE_GLOW_MAX_SUN_VIS,
  SHORE_GLOW_UNIFORM_FLOATS,
} from './types.ts';

function makeSpec(seed = 9876543n): RingSpec {
  const base = ringSpecFromName('shore-glow-test', { ringClass: 'small' }).spec;
  return {
    ...base,
    seed,
    oceanFraction: 0.45,
    atmosphere: { ...base.atmosphere, density: 1.0 },
  };
}

describe('shore-glow model, fast-skip gates, and WCAG luminance cap', () => {
  it('auto-discovers strictly behind ?flags=shore-glow at order 290 (between water and atmosphere)', () => {
    expect(flag).toBe(SHORE_GLOW_FLAG);
    expect(SHORE_GLOW_PASS_ORDER).toBe(PASS_ORDER.water + 10);
    expect(SHORE_GLOW_PASS_ORDER).toBeGreaterThan(PASS_ORDER.water);
    expect(SHORE_GLOW_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);

    const discovered = discoverPasses();
    expect(enabledPasses(discovered, new Set()).some((p) => p.id === 'shore-glow')).toBe(false);
    const entry = enabledPasses(discovered, new Set([SHORE_GLOW_FLAG])).find(
      (p) => p.id === 'shore-glow',
    );
    expect(entry).toBeDefined();
    const pass = entry?.module.default();
    expect(pass?.order).toBe(SHORE_GLOW_PASS_ORDER);
    pass?.destroy();
  });

  it('fast-skips bright daylight, airless worlds, dry worlds, and extreme altitudes', () => {
    const spec = makeSpec();
    expect(shouldSkipShoreGlow(spec, SHORE_GLOW_MAX_SUN_VIS + 0.01, 20)).toBe(true);
    expect(shouldSkipShoreGlow(spec, 0.9, 20)).toBe(true);
    expect(shouldSkipShoreGlow(spec, 0.0, SHORE_GLOW_MAX_ALT_M + 1)).toBe(true);
    expect(shouldSkipShoreGlow(spec, 0.0, Number.NaN)).toBe(true);
    expect(
      shouldSkipShoreGlow({ ...spec, atmosphere: { ...spec.atmosphere, density: 0 } }, 0.0, 20),
    ).toBe(true);
    expect(shouldSkipShoreGlow({ ...spec, oceanFraction: 0 }, 0.0, 20)).toBe(true);

    // Dusk, night, and eclipse totality below altitude cap activate cleanly.
    expect(shouldSkipShoreGlow(spec, 0.0, 20)).toBe(false);
    expect(shouldSkipShoreGlow(spec, 0.2, 800)).toBe(false);
    expect(computeShoreGlowNightStrength(0.5, 0.9)).toBe(0);
    expect(computeShoreGlowNightStrength(0.0, 0.0)).toBeCloseTo(1, 5);
    expect(computeShoreGlowNightStrength(0.18, 0.3)).toBeGreaterThan(0.2);
  });

  it('produces deterministic cyan-teal-emerald ring accents and sanitizes non-finite uniforms under CPU budget', async () => {
    const u0 = shoreGlowSeedUnit(111n);
    const u1 = shoreGlowSeedUnit(999999999n);
    expect(u0).toBe(shoreGlowSeedUnit(111n));
    expect(u0).not.toBe(u1);

    for (const seedUnit of [0, 0.25, 0.5, 0.75, 1]) {
      const rgb = shoreGlowHueAccent(seedUnit);
      expect(rgb[1] + rgb[2]).toBeGreaterThan(rgb[0] * 10);
      expect(rgb[0]).toBeLessThan(0.12);
    }

    const buf = new Float32Array(SHORE_GLOW_UNIFORM_FLOATS);
    packShoreGlowUniforms(buf, {
      camAbsS: Number.NaN,
      camU: Number.POSITIVE_INFINITY,
      camH: Number.NEGATIVE_INFINITY,
      animTimeS: Number.NaN,
      nightStrength: Number.NaN,
      accentRGB: [Number.NaN, Number.POSITIVE_INFINITY, -1],
      windS: Number.NaN,
      windU: Number.NaN,
      radiusM: -10,
      seedUnit: Number.NaN,
      reducedMotion: true,
    });
    for (let i = 0; i < buf.length; i++) {
      expect(Number.isFinite(buf[i])).toBe(true);
    }
    expect(buf[3]).toBe(0); // reducedMotion freezes wrapped time to 0
    expect(buf[11]).toBeCloseTo(SHORE_GLOW_MAX_LUMA, 5);
    expect(buf[11]).toBeCloseTo(SHORE_GLOW_HDR_CAP, 5);
    expect(buf[16]).toBe(1);

    const accent: [number, number, number] = [0.06, 0.88, 0.96];
    const n = 25_000;
    const m = await measureBudget(
      () => {
        for (let k = 0; k < n; k++) {
          shoreGlowHueAccent((k % 100) * 0.01, accent);
          packShoreGlowUniforms(buf, {
            camAbsS: k * 17.3,
            camU: (k % 23) * 11,
            camH: 12,
            animTimeS: k * 0.05,
            nightStrength: 0.9,
            accentRGB: accent,
            windS: 2.5,
            windU: -0.8,
            radiusM: 120_000,
            seedUnit: 0.37,
            reducedMotion: false,
          });
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const nsPerFrame = (m.normalisedMs * 1e6) / n;
    // Real budget <= 1,500 ns per frame; CI 10x cap 15,000 ns.
    console.log(`ShoreGlowPass CPU pack: ${nsPerFrame.toFixed(0)} ns/frame (norm)`);
    expect(nsPerFrame).toBeLessThan(15_000);
  });

  it('honors O-Neill Option B 3L+3W multi-tile glass-bay skip while keeping Option A and land strips active', () => {
    const base = makeSpec();
    const banded = ONEILL_CYLINDER_PRESETS['island-three-banded'];
    const optB: RingSpec = {
      ...base,
      radiusM: banded.radiusM,
      widthM: banded.widthM,
      circumferenceM: banded.circumferenceM,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const optBOdd: RingSpec = { ...optB, bands: 3 };
    const optBDefaulted = { ...optB, bands: undefined } as unknown as RingSpec;
    const optA: RingSpec = { ...optB, bands: 1, generator: 'oneill-habitat-v1' };

    expect(shoreGlowOneillBandPairCount(base)).toBe(0);
    expect(shoreGlowOneillBandPairCount(optA)).toBe(0);
    expect(shoreGlowOneillBandPairCount(optB)).toBe(3);
    expect(shoreGlowOneillBandPairCount(optBOdd)).toBe(3);
    expect(shoreGlowOneillBandPairCount(optBDefaulted)).toBe(3);

    const posAtNorm = (sNorm: number) => {
      const absSM = sNorm * optB.circumferenceM;
      const ts0 = Math.floor(absSM / TILE_BASE_M);
      const s = absSM - ts0 * TILE_BASE_M;
      return { ts0, s, u: 0, h: 12 };
    };

    const landPos = posAtNorm(0.083);
    const windowPos0 = posAtNorm(0.25);
    const windowPos1 = posAtNorm(0.583);
    const windowPos2 = posAtNorm(0.917);

    // Multi-tile verification: ts0 spans multiple 64 m tiles across the circumference.
    expect(windowPos0.ts0).toBeGreaterThan(10);
    expect(isShoreGlowOnOneillWindow(base, windowPos0)).toBe(false);
    expect(isShoreGlowOnOneillWindow(optA, windowPos0)).toBe(false);
    expect(isShoreGlowOnOneillWindow(optB, landPos)).toBe(false);
    expect(isShoreGlowOnOneillWindow(optB, windowPos0)).toBe(true);
    expect(isShoreGlowOnOneillWindow(optB, windowPos1)).toBe(true);
    expect(isShoreGlowOnOneillWindow(optB, windowPos2)).toBe(true);
    expect(isShoreGlowOnOneillWindow(optBOdd, windowPos0)).toBe(true);
    expect(isShoreGlowOnOneillWindow(optBDefaulted, windowPos0)).toBe(true);

    // Glass bays fast-skip even when nightStrength override is forced; land strips remain active.
    expect(shouldSkipShoreGlow(optB, 0.0, 12, { nightStrength: 0.9 }, windowPos0)).toBe(true);
    expect(shouldSkipShoreGlow(optB, 0.0, 12, { nightStrength: 0.9 }, landPos)).toBe(false);
    expect(shouldSkipShoreGlow(optA, 0.0, 12, { nightStrength: 0.9 }, windowPos0)).toBe(false);
  });
});

describe('ShoreGlowPass lifecycle, coalescing, and WGSL safety (Node mock GPU)', () => {
  it('skips bright daylight with 0 draws, coalesces at night, cancels stale async init, and guards rp.end', async () => {
    expect(SHORE_GLOW_SHADER_WGSL).toBe(buildShoreGlowShaderWgsl(false));
    expect(SHORE_GLOW_SHADER_F16_WGSL).toBe(buildShoreGlowShaderWgsl(true));
    expect(SHORE_GLOW_SHADER_WGSL).not.toContain('enable f16;');
    expect(SHORE_GLOW_SHADER_WGSL).toContain('alias sgf16 = f32;');
    expect(SHORE_GLOW_SHADER_F16_WGSL).toContain('enable f16;');
    expect(SHORE_GLOW_SHADER_F16_WGSL).toContain('alias sgf16 = f16;');
    expect(SHORE_GLOW_SHADER_F16_WGSL).toContain('alias sgvec3 = vec3<f16>;');
    for (const wgsl of [SHORE_GLOW_SHADER_WGSL, SHORE_GLOW_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('@interpolate(flat) farZ: f32');
      expect(wgsl).toContain('if (depth <= max(in.farZ, 1e-6))');
      expect(wgsl).toContain('if (worldH <= minH || worldH >= maxH)');
      expect(wgsl).toContain('if (dims.x <= 0 || dims.y <= 0)');
      expect(wgsl).toContain('fn sgClampHdr(');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      expect(wgsl).not.toMatch(/\bmeta\s*:/);
      // Every numeric smoothstep(lo, hi, ...) must have strictly ordered lo < hi.
      for (const m of wgsl.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };

    try {
      let createBufCalls = 0;
      const pending: Array<() => void> = [];
      let drawCalls = 0;
      let sharedDraws = 0;
      let passEnded = 0;
      let rpThrow = false;

      const device = {
        createShaderModule: () => ({}) as GPUShaderModule,
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBuffer: () => {
          createBufCalls++;
          return { destroy: () => {} } as unknown as GPUBuffer;
        },
        createRenderPipelineAsync: () =>
          new Promise<GPURenderPipeline>((resolve) => {
            pending.push(() => resolve({} as GPURenderPipeline));
          }),
        createBindGroup: () => ({}) as GPUBindGroup,
        queue: { writeBuffer: () => {} },
      } as unknown as GPUDevice;

      const ring = makeSpec();
      const pass = createShoreGlowPass() as ShoreGlowPass;

      // Cancel mid-async compile: must not allocate paramsBuffer on stale resolve.
      const init1 = pass.init(device, ring);
      pass.destroy();
      pending.shift()?.();
      await init1;
      expect(createBufCalls).toBe(0);

      // Normal init resolves depthless + read-only-depth pipelines.
      const init2 = pass.init(device, ring);
      pending.shift()?.();
      await Promise.resolve();
      pending.shift()?.();
      await init2;
      expect(createBufCalls).toBe(1);

      const encoder = {
        beginRenderPass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {
            drawCalls++;
            if (rpThrow) throw new Error('boom');
          },
          end: () => {
            passEnded++;
          },
        }),
      } as unknown as GPUCommandEncoder;

      const dayTimeS = timeForDayFraction(ring, 0, 0.5);
      const nightTimeS = timeForDayFraction(ring, 0, 0.0);
      const baseCtx: FrameContext = {
        device,
        encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: {
          ts0: 0,
          s: 0,
          u: 0,
          h: 12,
          yaw: 0,
          pitch: 0,
          fovRad: 1,
          timeS: dayTimeS,
        } as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 12 },
        ring,
        timeS: dayTimeS,
        quality: 'high',
        width: 1280,
        height: 720,
      };

      // Bright daylight -> 0 GPU draws.
      pass.encode(baseCtx);
      expect(pass.lastDrawn).toBe(false);
      expect(drawCalls).toBe(0);

      // Night -> draws standalone and closes rp cleanly.
      pass.encode({ ...baseCtx, timeS: nightTimeS });
      expect(pass.lastDrawn).toBe(true);
      expect(pass.lastCoalesced).toBe(false);
      expect(drawCalls).toBe(1);
      expect(passEnded).toBe(1);

      // Night with sharedColorPass -> coalesces cleanly with 0 extra render pass.
      pass.encode({
        ...baseCtx,
        timeS: nightTimeS,
        sharedColorPass: {
          hasDepth: false,
          encoder: {
            setViewport: () => {},
            setScissorRect: () => {},
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              sharedDraws++;
            },
          } as unknown as GPURenderPassEncoder,
        },
      } as unknown as FrameContext);
      expect(pass.lastDrawn).toBe(true);
      expect(pass.lastCoalesced).toBe(true);
      expect(sharedDraws).toBe(1);

      // Exception during standalone draw still runs rp.end() via finally.
      rpThrow = true;
      expect(() => pass.encode({ ...baseCtx, timeS: nightTimeS })).toThrow('boom');
      expect(passEnded).toBe(2);

      pass.destroy();
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });

  it('sets VERTEX|FRAGMENT visibility, applies 5-arg dynamic viewport on standalone passes, draws 6 vertices, and guards missing targets', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };

    try {
      let bglEntries: Array<{ binding: number; visibility: number }> = [];
      let drawVertices = 0;
      const viewports: Array<[number, number, number, number]> = [];
      const scissors: Array<[number, number, number, number]> = [];
      const rpMock = {
        setViewport: (x: number, y: number, w: number, h: number) => viewports.push([x, y, w, h]),
        setScissorRect: (x: number, y: number, w: number, h: number) => scissors.push([x, y, w, h]),
        setPipeline: () => {},
        setBindGroup: () => {},
        draw: (v: number) => {
          drawVertices = v;
        },
        end: () => {},
      };
      const fakeDevice = {
        createShaderModule: () => ({}),
        createBindGroupLayout: (desc: {
          entries: Array<{ binding: number; visibility: number }>;
        }) => {
          bglEntries = desc.entries;
          return {};
        },
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {} },
      } as unknown as GPUDevice;

      const ring = makeSpec();
      const pass = createShoreGlowPass() as ShoreGlowPass;
      await pass.init(fakeDevice, ring);
      expect(bglEntries.find((e) => e.binding === 0)?.visibility).toBe(3);
      expect(bglEntries.find((e) => e.binding === 1)?.visibility).toBe(3);
      expect('lastEncodeCpuMs' in pass).toBe(false);

      // Missing colorView / depthView / frameUniforms fast-returns cleanly.
      const encoder = { beginRenderPass: () => rpMock } as unknown as GPUCommandEncoder;
      pass.encode({
        device: fakeDevice,
        encoder,
        colorView: null as never,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.2, fovRad: 1, timeS: 0 } as never,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 0,
        quality: 'high',
        width: 1280,
        height: 720,
      });
      expect(pass.lastDrawn).toBe(false);

      // Standalone draw honors targets.internalWidth/Height over fallback width/height.
      pass.setDebugOverride({ nightStrength: 0.9 });
      pass.encode({
        device: fakeDevice,
        encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.2, fovRad: 1, timeS: 0 } as never,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 0,
        quality: 'high',
        width: 1280,
        height: 720,
        targets: { internalWidth: 640, internalHeight: 360 } as never,
      } as never);
      expect(pass.lastDrawn).toBe(true);
      expect(drawVertices).toBe(6);
      expect(viewports.at(-1)).toEqual([0, 0, 640, 360]);
      expect(scissors.at(-1)).toEqual([0, 0, 640, 360]);

      // Invalid internal dims fall back cleanly to ctx.width/ctx.height.
      pass.encode({
        device: fakeDevice,
        encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.2, fovRad: 1, timeS: 0 } as never,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 0,
        quality: 'high',
        width: 1280,
        height: 720,
        targets: { internalWidth: 0, internalHeight: Number.NaN } as never,
      } as never);
      expect(viewports.at(-1)).toEqual([0, 0, 1280, 720]);
      pass.destroy();
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });

  it('compiles hardware shader-f16 when supported, resets f16 state on destroy, and skips Option B glass bays in encode', async () => {
    const shaderCodes: string[] = [];
    const makeMockDevice = (hasF16: boolean) =>
      ({
        features: { has: (f: string) => hasF16 && f === 'shader-f16' },
        createShaderModule: (d: { code: string }) => {
          shaderCodes.push(d.code);
          return {};
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {} },
      }) as unknown as GPUDevice;

    const ring = makeSpec();
    const pass = createShoreGlowPass() as ShoreGlowPass;
    const f16Device = makeMockDevice(true);
    await pass.init(f16Device, ring);
    expect(pass.usingF16).toBe(true);
    expect(shaderCodes.at(-1)).toBe(SHORE_GLOW_SHADER_F16_WGSL);

    const rpMock = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {},
      end: () => {},
    };
    const encoder = { beginRenderPass: () => rpMock } as unknown as GPUCommandEncoder;
    const banded = ONEILL_CYLINDER_PRESETS['island-three-banded'];
    const optB: RingSpec = {
      ...ring,
      radiusM: banded.radiusM,
      widthM: banded.widthM,
      circumferenceM: banded.circumferenceM,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    pass.setRing(optB);
    pass.setDebugOverride({ nightStrength: 0.9 });

    // Multi-tile glass window bay (sNorm = 0.25) -> 0 GPU draws.
    const glassAbsS = 0.25 * optB.circumferenceM;
    const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
    pass.encode({
      device: f16Device,
      encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: {
        ts0: glassTs0,
        s: glassAbsS - glassTs0 * TILE_BASE_M,
        u: 0,
        h: 12,
        yaw: 0,
        pitch: -0.2,
        fovRad: 1,
        timeS: 0,
      } as never,
      origin: { absS: glassAbsS, u: 0, h: 12 },
      ring: optB,
      timeS: 0,
      quality: 'high',
      width: 1280,
      height: 720,
    });
    expect(pass.lastDrawn).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    // Multi-tile land strip (sNorm = 0.083) -> active draw on f16 pipeline.
    const landAbsS = 0.083 * optB.circumferenceM;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    pass.encode({
      device: f16Device,
      encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: {
        ts0: landTs0,
        s: landAbsS - landTs0 * TILE_BASE_M,
        u: 0,
        h: 12,
        yaw: 0,
        pitch: -0.2,
        fovRad: 1,
        timeS: 0,
      } as never,
      origin: { absS: landAbsS, u: 0, h: 12 },
      ring: optB,
      timeS: 0,
      quality: 'high',
      width: 1280,
      height: 720,
    });
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

    // destroy() resets both usingF16 and lastUsedF16 cleanly.
    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    // f32 fallback when device lacks shader-f16.
    await pass.init(makeMockDevice(false), ring);
    expect(pass.usingF16).toBe(false);
    expect(shaderCodes.at(-1)).toBe(SHORE_GLOW_SHADER_WGSL);
    pass.destroy();
  });

  it('hardens WGSL finiteness, overflow-safe wrapping, explicit bands=0, f16 fallback, coalesced target guards, and steady-frame upload dedup', async () => {
    for (const src of [SHORE_GLOW_SHADER_WGSL, SHORE_GLOW_SHADER_F16_WGSL]) {
      const code = src.replace(/\/\/[^\n]*/g, '');
      expect(code).not.toMatch(/\bnormalize\s*\(/);
      expect(code).not.toMatch(/\b([A-Za-z_]\w*(?:\.[xyzwrgba]+)?)\s*==\s*\1\b/);
      expect(code).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(code).not.toContain('vec4<f32>(0.0, 0.0, 2.0, 1.0)');
      expect(code).toContain('safeCap / max(peak, 1e-6)');
    }

    const hugeWrap = wrapShoreGlowAbsS({ ts0: 5 * 2 ** 1018, s: 91.5 }, 20_480);
    expect(Number.isFinite(hugeWrap)).toBe(true);
    expect(hugeWrap).toBeGreaterThanOrEqual(0);
    expect(hugeWrap).toBeLessThan(20_480);
    expect(Object.is(wrapShoreGlowAbsS({ ts0: 0, s: -0 }, 20_480), 0)).toBe(true);

    // Explicit bands: 0 / bands: 1 on oneill-banded-v1 honors Option A (0 pairs), not 3.
    expect(
      shoreGlowOneillBandPairCount({ ends: 'caps', bands: 0, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      shoreGlowOneillBandPairCount({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(shoreGlowOneillBandPairCount({ ends: 'caps', generator: '  ONEILL-BANDED-V1  ' })).toBe(
      3,
    );
    expect(shoreGlowSeedUnit(undefined)).toBeGreaterThanOrEqual(0);
    expect(shoreGlowSeedUnit(42)).toBeLessThan(1);
    expect(shouldSkipShoreGlow({ ...makeSpec(), condition: ' WRECKED ' as 'wrecked' }, 0, 10)).toBe(
      true,
    );

    const ring = makeSpec();
    let f16Rejected = false;
    let writeCount = 0;
    const rpMock = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {},
      end: () => {},
    } as unknown as GPURenderPassEncoder;
    const fallbackDevice = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: (desc: GPUShaderModuleDescriptor) => {
        if (desc.code.includes('enable f16;')) {
          f16Rejected = true;
          throw new Error('f16 compile failure');
        }
        return {} as GPUShaderModule;
      },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: () => {
          writeCount++;
        },
      },
    } as unknown as GPUDevice;

    const pass = createShoreGlowPass() as ShoreGlowPass;
    pass.setDebugOverride({ nightStrength: 0.9, timeS: 12 });
    await pass.init(fallbackDevice, ring);
    expect(f16Rejected).toBe(true);
    expect(pass.usingF16).toBe(false);

    // Incomplete standalone encoder skips BEFORE writeBuffer.
    const view = { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.2, fovRad: 1, timeS: 0 } as never;
    pass.encode({
      device: fallbackDevice,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: null as never,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 12 },
      ring,
      timeS: 12,
      quality: 'high',
      width: 1280,
      height: 720,
    });
    expect(pass.lastDrawn).toBe(false);
    expect(writeCount).toBe(0);

    // Coalesced sharedColorPass succeeds WITHOUT standalone colorView/encoder, and deduplicates steady uploads.
    const coalescedCtx = {
      device: fallbackDevice,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: null as never,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 12 },
      ring,
      timeS: 12,
      quality: 'high',
      width: 1280,
      height: 720,
      sharedColorPass: { encoder: rpMock, hasDepth: false, hasReadOnlyDepth: true },
    } as unknown as FrameContext;

    pass.encode(coalescedCtx);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(80);
    expect(writeCount).toBe(1);

    pass.encode(coalescedCtx);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCount).toBe(1);
    pass.destroy();
    expect(pass.lastUploadedBytes).toBe(0);
  });
});
