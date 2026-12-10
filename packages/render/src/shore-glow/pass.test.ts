// Unit, lifecycle, fast-skip, WGSL contract, and Rule-9 CPU budget tests for ShoreGlowPass (`?flags=shore-glow`).
import { type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  computeShoreGlowNightStrength,
  packShoreGlowUniforms,
  shoreGlowHueAccent,
  shoreGlowSeedUnit,
  shouldSkipShoreGlow,
} from './model.ts';
import createShoreGlowPass, {
  flag,
  SHORE_GLOW_PASS_ORDER,
  SHORE_GLOW_SHADER_WGSL,
  type ShoreGlowPass,
} from './pass.ts';
import {
  SHORE_GLOW_FLAG,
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
});

describe('ShoreGlowPass lifecycle, coalescing, and WGSL safety (Node mock GPU)', () => {
  it('skips bright daylight with 0 draws, coalesces at night, cancels stale async init, and guards rp.end', async () => {
    expect(SHORE_GLOW_SHADER_WGSL).toContain('@interpolate(flat) farZ: f32');
    expect(SHORE_GLOW_SHADER_WGSL).toContain('if (depth <= max(in.farZ, 1e-6))');
    expect(SHORE_GLOW_SHADER_WGSL).toContain('if (worldH <= minH || worldH >= maxH)');
    expect(SHORE_GLOW_SHADER_WGSL).toContain('if (dims.x <= 0 || dims.y <= 0)');
    expect(SHORE_GLOW_SHADER_WGSL).not.toContain('dpdx(');
    expect(SHORE_GLOW_SHADER_WGSL).not.toContain('dpdy(');
    expect(SHORE_GLOW_SHADER_WGSL).not.toContain('fwidth(');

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
});
