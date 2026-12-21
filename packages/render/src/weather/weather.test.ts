import type { FrameContext, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { FakeView } from '../frame/testing.ts';
import {
  CLOUD_PRECIP_CEILING_M,
  CLOUD_PRECIP_FADE_START_M,
  createWeatherVisualState,
  evaluateLightningPulse,
  evaluateWeatherVisualInto,
  LIGHTNING_MAX_INTENSITY,
  packWeatherUniforms,
  WEATHER_VACUUM_DENSITY_CUTOFF,
} from './model.ts';
import createWeatherPass, {
  buildWeatherShaderWgsl,
  flag,
  WEATHER_HDR_CAP,
  WEATHER_PASS_ORDER,
  WEATHER_SHADER_F16_WGSL,
  WEATHER_SHADER_WGSL,
  WeatherPass,
} from './pass.ts';
import { WEATHER_PRECIP_FLAG, WEATHER_UNIFORM_FLOATS, type WeatherRenderSample } from './types.ts';

function makeSpec(seed = 1234567n): RingSpec {
  const base = ringSpecFromName('weather-render-test', { ringClass: 'small' }).spec;
  return { ...base, seed };
}

function makeSample(overrides: Partial<WeatherRenderSample> = {}): WeatherRenderSample {
  return {
    precipKind: 'rain',
    precipRate: 0.75,
    windS_mps: 12,
    windU_mps: -4,
    cloudCover: 0.85,
    visibilityM: 2_500,
    stormCellDistM: 4_000,
    seasonPhase: 0.25,
    tempC: 11,
    airDensity: 0.95,
    ...overrides,
  };
}

describe('weather render model & WCAG flash limiter', () => {
  it('evaluates deterministic visuals, honors external WeatherRenderSample, and fast-skips thin air', () => {
    const spec = makeSpec();
    const a = createWeatherVisualState();
    const b = createWeatherVisualState();
    evaluateWeatherVisualInto(spec, 12_000, 15_000, 12, 6_400, 0.3, null, null, a, false);
    evaluateWeatherVisualInto(spec, 12_000, 15_000, 12, 6_400, 0.3, null, null, b, false);
    expect(a).toEqual(b);

    const snow = evaluateWeatherVisualInto(
      spec,
      12_000,
      0,
      200,
      1_000,
      0,
      makeSample({
        precipKind: 'snow',
        precipRate: 0.8,
        tempC: -4,
        stormCellDistM: Number.POSITIVE_INFINITY,
      }),
      null,
      createWeatherVisualState(),
      false,
    );
    expect(snow.precipKindCode).toBe(2);
    expect(snow.precipRate).toBeCloseTo(0.8, 5);
    expect(snow.wetSurface).toBe(0);
    expect(snow.lightningFlash).toBe(0);

    const vac = { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } };
    const clearVac = evaluateWeatherVisualInto(
      vac,
      12_000,
      0,
      10,
      1_000,
      0,
      makeSample({ precipKind: 'rain', precipRate: 0.9 }),
      null,
      createWeatherVisualState(),
      false,
    );
    expect(clearVac.precipKindCode).toBe(0);
    expect(clearVac.precipRate).toBe(0);
    expect(clearVac.wetSurface).toBe(0);
    expect(clearVac.lightningFlash).toBe(0);

    // Above 5 * H (> 5 * 8500 / gravityG) suppresses precipitation & haze cleanly.
    const highAltM = 5.2 * (8500 / spec.gravityG);
    const highAlt = evaluateWeatherVisualInto(
      spec,
      12_000,
      0,
      highAltM,
      1_000,
      0,
      null,
      null,
      createWeatherVisualState(),
      false,
    );
    expect(highAlt.airDensity).toBeLessThan(0.007);
    expect(highAlt.precipKindCode).toBe(0);
    expect(highAlt.precipRate).toBe(0);
    expect(highAlt.lightningFlash).toBe(0);

    // Above cloud deck (h >= 2,500 m, including h = 3.1 km flight altitude #5223) shuts off
    // snow/rain/dust cleanly, even when ground-level WeatherRenderSample reports heavy snow.
    const aboveDeckSample = evaluateWeatherVisualInto(
      spec,
      12_000,
      0,
      3_100,
      1_000,
      0,
      makeSample({
        precipKind: 'snow',
        precipRate: 0.9,
        tempC: -12,
        stormCellDistM: Number.POSITIVE_INFINITY,
      }),
      null,
      createWeatherVisualState(),
      false,
    );
    expect(aboveDeckSample.precipKindCode).toBe(0);
    expect(aboveDeckSample.precipRate).toBe(0);
    expect(aboveDeckSample.lightningFlash).toBe(0);

    // Mid-transition inside fade band (CLOUD_PRECIP_FADE_START_M..CLOUD_PRECIP_CEILING_M) attenuates smoothly.
    const midDeckM = 0.5 * (CLOUD_PRECIP_FADE_START_M + CLOUD_PRECIP_CEILING_M);
    const midDeck = evaluateWeatherVisualInto(
      spec,
      12_000,
      0,
      midDeckM,
      1_000,
      0,
      makeSample({ precipKind: 'rain', precipRate: 1.0 }),
      null,
      createWeatherVisualState(),
      false,
    );
    expect(midDeck.precipRate).toBeCloseTo(0.5, 4);

    // Analytical fallback stays calm at night where synoptic wave alone is quiet (no nightBoost storm).
    const nightSpec = {
      ...spec,
      light: { kind: 'orbital' as const, orbit: { tiltRad: 0.2, dayLengthS: 86_400, phase: 0 } },
    };
    let nightQuietCount = 0;
    for (let k = 0; k < 12; k++) {
      const s = evaluateWeatherVisualInto(
        nightSpec,
        k * 40_000,
        0,
        200,
        0,
        0,
        null,
        null,
        createWeatherVisualState(),
        false,
      );
      if (s.precipRate === 0) nightQuietCount++;
    }
    expect(nightQuietCount).toBeGreaterThan(4);
  });

  it('bounds lightning sky pulses strictly within WCAG 2.2 SC 2.3.1 (<= 1 pulse / 3.5s, deltaL < 0.10)', () => {
    const fps = 30;
    const durationS = 20;
    const totalFrames = fps * durationS;
    const intensities: number[] = [];
    for (let f = 0; f < totalFrames; f++) {
      const t = f / fps;
      const p = evaluateLightningPulse(0.42, t, 2_000, 0.95, 1.0);
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(LIGHTNING_MAX_INTENSITY);
      intensities.push(p);
    }

    // Sliding 1-second window transitions across rising threshold must never exceed 1 (<< 3 Hz WCAG).
    let risingPeaksIn1s = 0;
    const peakTimes: number[] = [];
    for (let i = 1; i < intensities.length; i++) {
      const prev = intensities[i - 1] as number;
      const curr = intensities[i] as number;
      if (prev <= 0.02 && curr > 0.02) {
        peakTimes.push(i / fps);
      }
    }
    for (let start = 0; start < peakTimes.length; start++) {
      const t0 = peakTimes[start] as number;
      let count = 0;
      for (let j = start; j < peakTimes.length; j++) {
        if ((peakTimes[j] as number) - t0 <= 1.0) count++;
      }
      if (count > risingPeaksIn1s) risingPeaksIn1s = count;
    }
    expect(risingPeaksIn1s).toBeLessThanOrEqual(1);

    // Peak HDR sky contribution keeps full-frame relative luminance swing safely < 0.10.
    expect(LIGHTNING_MAX_INTENSITY * 0.45).toBeLessThan(0.1);
  });

  it('sanitizes non-finite uniforms and runs under CPU budget via measureBudget', async () => {
    const spec = makeSpec();
    const state = evaluateWeatherVisualInto(
      spec,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
      Number.NaN,
      null,
      null,
      createWeatherVisualState(),
      false,
    );
    const buf = new Float32Array(WEATHER_UNIFORM_FLOATS);
    packWeatherUniforms(buf, state, Number.NaN, Number.NaN, Number.NaN, spec.star.colorRGB);
    for (let i = 0; i < buf.length; i++) {
      expect(Number.isFinite(buf[i])).toBe(true);
    }

    const n = 20_000;
    const m = await measureBudget(
      () => {
        for (let k = 0; k < n; k++) {
          evaluateWeatherVisualInto(
            spec,
            k * 37,
            (k % 11) * 500,
            20,
            k * 0.1,
            0.2,
            null,
            null,
            state,
            false,
          );
          packWeatherUniforms(buf, state, 20, k * 0.1, 0.4, spec.star.colorRGB);
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const nsPerFrame = (m.normalisedMs * 1e6) / n;
    // Real budget <= 2,000 ns (0.002 ms) per frame; CI 10x cap 20,000 ns.
    console.log(`WeatherPass CPU model+pack: ${(nsPerFrame).toFixed(0)} ns/frame (norm)`);
    expect(nsPerFrame).toBeLessThan(20_000);
  });
});

describe('WeatherPass lifecycle & encode safety (Node mock GPU)', () => {
  it('skips encode cleanly on clear sky, handles init/destroy cancellation, and guards rp.end via try/finally', async () => {
    expect(flag).toBe(WEATHER_PRECIP_FLAG);
    const pass = createWeatherPass() as WeatherPass;
    expect(pass.order).toBe(WEATHER_PASS_ORDER);

    const destroyed: string[] = [];
    let drawCalls = 0;
    let passEnded = 0;
    let rpThrow = false;

    const fakeBuffer = { destroy: () => destroyed.push('buf') } as unknown as GPUBuffer;
    const fakeDevice = {
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createBuffer: () => fakeBuffer,
      createRenderPipeline: () => ({}) as GPURenderPipeline,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };

    try {
      const ring = debugRing();
      await pass.init(fakeDevice, ring);

      const fakeEncoder = {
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

      const ctx: FrameContext = {
        device: fakeDevice,
        encoder: fakeEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: new FakeView() as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 10 },
        ring,
        timeS: 0,
        quality: 'high',
        width: 1280,
        height: 720,
      };

      // Clear weather -> 0 draw calls.
      pass.setDebugOverride({
        precipKind: 'none',
        precipRate: 0,
        wetSurface: 0,
        lightningFlash: 0,
      });
      pass.encode(ctx);
      expect(pass.lastDrawn).toBe(false);
      expect(drawCalls).toBe(0);

      // Active rain -> draws and closes render pass cleanly.
      pass.setDebugOverride({
        precipKind: 'rain',
        precipRate: 0.85,
        wetSurface: 0.6,
        windS_mps: 10,
      });
      pass.encode(ctx);
      expect(pass.lastDrawn).toBe(true);
      expect(drawCalls).toBe(1);
      expect(passEnded).toBe(1);

      // Exception inside draw still executes rp.end() via finally and clears colorAttachment.view.
      rpThrow = true;
      expect(() => pass.encode(ctx)).toThrow('boom');
      expect(passEnded).toBe(2);

      pass.destroy();
      expect(destroyed.length).toBeGreaterThanOrEqual(1);
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });

  it('uses Z-up wet-surface grazing/ripples, prefers createRenderPipelineAsync with stale #initToken cancellation, and clears colorAttachment.view (#1460)', async () => {
    expect(WEATHER_SHADER_WGSL).toContain('1.0 - abs(viewDir.z)');
    expect(WEATHER_SHADER_WGSL).toContain('rel.x * 1.3 + rel.y * 1.1');
    expect(WEATHER_SHADER_WGSL).toContain('max(dims - vec2<i32>(1), vec2<i32>(0))');

    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };

    try {
      let createBufCalls = 0;
      let asyncCalls = 0;
      const pending: Array<() => void> = [];
      let lastDesc: GPURenderPassDescriptor | null = null;
      const asyncDevice = {
        createShaderModule: () => ({}) as GPUShaderModule,
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBuffer: () => {
          createBufCalls++;
          return { destroy: () => {} } as unknown as GPUBuffer;
        },
        createRenderPipelineAsync: () => {
          asyncCalls++;
          return new Promise<GPURenderPipeline>((resolve) => {
            pending.push(() => resolve({} as GPURenderPipeline));
          });
        },
        createBindGroup: () => ({}) as GPUBindGroup,
        queue: { writeBuffer: () => {} },
      } as unknown as GPUDevice;

      const pass = createWeatherPass() as WeatherPass;
      const ring = debugRing();

      // Cancel mid-async compile: must not allocate paramsBuffer when stale promise resolves.
      const init1 = pass.init(asyncDevice, ring);
      pass.destroy();
      pending.shift()?.();
      await init1;
      expect(asyncCalls).toBe(1);
      expect(createBufCalls).toBe(0);

      // Normal async init compiles depthless + read-only-depth pipelines, allocates paramsBuffer once,
      // and clears colorAttachment.view after encode.
      const init2 = pass.init(asyncDevice, ring);
      pending.shift()?.();
      await Promise.resolve();
      pending.shift()?.();
      await init2;
      expect(asyncCalls).toBe(3);
      expect(createBufCalls).toBe(1);

      pass.setDebugOverride({
        precipKind: 'rain',
        precipRate: 0.7,
        wetSurface: 0.5,
      });
      const encoder = {
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          lastDesc = desc;
          return {
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {},
            end: () => {},
          };
        },
      } as unknown as GPUCommandEncoder;
      pass.encode({
        device: asyncDevice,
        encoder,
        colorView: { label: 'scene.color' } as unknown as GPUTextureView,
        depthView: { label: 'scene.depth' } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: new FakeView() as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 10 },
        ring,
        timeS: 1,
        quality: 'high',
        width: 1280,
        height: 720,
      });
      const colorAtt = [
        ...((lastDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? []),
      ][0];
      expect(colorAtt?.view).toBeUndefined();

      // Minimal coalesced sharedColorPass encoder without setViewport/setScissorRect must not throw.
      let sharedDraws = 0;
      pass.encode({
        device: asyncDevice,
        encoder,
        colorView: { label: 'scene.color' } as unknown as GPUTextureView,
        depthView: { label: 'scene.depth' } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: new FakeView() as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 10 },
        ring,
        timeS: 2,
        quality: 'high',
        width: 1280,
        height: 720,
        sharedColorPass: {
          hasDepth: false,
          encoder: {
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              sharedDraws++;
            },
          } as unknown as GPURenderPassEncoder,
        },
      } as unknown as FrameContext);
      expect(sharedDraws).toBe(1);
      expect(pass.lastCoalesced).toBe(true);

      // Partial/non-finite targets.internalWidth/Height fall back to ctx.width/height.
      const viewports: Array<[number, number, number, number]> = [];
      const scissors: Array<[number, number, number, number]> = [];
      pass.encode({
        device: asyncDevice,
        encoder,
        colorView: { label: 'scene.color' } as unknown as GPUTextureView,
        depthView: { label: 'scene.depth' } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: new FakeView() as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 10 },
        ring,
        timeS: 3,
        quality: 'high',
        width: 1280,
        height: 720,
        targets: {
          internalWidth: 0,
          internalHeight: Number.NaN,
        },
        sharedColorPass: {
          hasDepth: false,
          encoder: {
            setViewport: (x: number, y: number, w: number, h: number) =>
              viewports.push([x, y, w, h]),
            setScissorRect: (x: number, y: number, w: number, h: number) =>
              scissors.push([x, y, w, h]),
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {},
          } as unknown as GPURenderPassEncoder,
        },
      } as unknown as FrameContext);
      expect(viewports).toEqual([[0, 0, 1280, 720]]);
      expect(scissors).toEqual([[0, 0, 1280, 720]]);

      // Read-only depth host coalesces; writable depth host falls back standalone (#2080).
      let roDraws = 0;
      pass.encode({
        device: asyncDevice,
        encoder,
        colorView: { label: 'scene.color' } as unknown as GPUTextureView,
        depthView: { label: 'scene.depth' } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: new FakeView() as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 10 },
        ring,
        timeS: 3.1,
        quality: 'high',
        width: 1280,
        height: 720,
        sharedColorPass: {
          hasDepth: true,
          hasReadOnlyDepth: true,
          encoder: {
            setViewport: () => {},
            setScissorRect: () => {},
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              roDraws++;
            },
          } as unknown as GPURenderPassEncoder,
        },
      } as unknown as FrameContext);
      expect(roDraws).toBe(1);
      expect(pass.lastCoalesced).toBe(true);

      pass.encode({
        device: asyncDevice,
        encoder,
        colorView: { label: 'scene.color' } as unknown as GPUTextureView,
        depthView: { label: 'scene.depth' } as unknown as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: new FakeView() as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 10 },
        ring,
        timeS: 3.2,
        quality: 'high',
        width: 1280,
        height: 720,
        sharedColorPass: {
          hasDepth: true,
          encoder: {
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              roDraws++;
            },
          } as unknown as GPURenderPassEncoder,
        },
      } as unknown as FrameContext);
      expect(roDraws).toBe(1);
      expect(pass.lastCoalesced).toBe(false);

      // Throwing beginRenderPass still clears colorAttachment.view in finally.
      let throwDesc: GPURenderPassDescriptor | null = null;
      const throwingEncoder = {
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          throwDesc = desc;
          throw new Error('simulated beginRenderPass failure');
        },
      } as unknown as GPUCommandEncoder;
      expect(() =>
        pass.encode({
          device: asyncDevice,
          encoder: throwingEncoder,
          colorView: { label: 'scene.color' } as unknown as GPUTextureView,
          depthView: { label: 'scene.depth' } as unknown as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          view: new FakeView() as unknown as FrameContext['view'],
          origin: { absS: 0, u: 0, h: 10 },
          ring,
          timeS: 4,
          quality: 'high',
          width: 1280,
          height: 720,
        }),
      ).toThrow('simulated beginRenderPass failure');
      const throwAtt = [
        ...((throwDesc as GPURenderPassDescriptor | null)?.colorAttachments ?? []),
      ][0];
      expect(throwAtt?.view).toBeUndefined();

      expect(WEATHER_SHADER_WGSL).toContain('1.0 - smoothstep(0.0, 0.038, dx)');
      expect(WEATHER_SHADER_WGSL).toContain('1.0 - smoothstep(0.012, 0.09, dist)');
      expect(WEATHER_SHADER_WGSL).not.toContain('smoothstep(0.038, 0.0');
      expect(WEATHER_SHADER_WGSL).not.toContain('smoothstep(0.09, 0.012');
      expect(WEATHER_SHADER_WGSL).toContain('precipLight');
      expect(WEATHER_SHADER_WGSL).toContain('if (dims.x <= 0 || dims.y <= 0)');
      expect(WEATHER_SHADER_WGSL).toContain('u32(max(wu.metrics.x + 0.5, 0.0))');
      expect(WEATHER_SHADER_WGSL).toContain('omz * omz * (0.82 + 0.18 * omz)');
      expect(WEATHER_SHADER_WGSL).toContain('fn clampWeatherHdr(');
      expect(WEATHER_SHADER_WGSL.replace(/\/\/[^\n]*/g, '')).not.toMatch(/\bpow\s*\(/);
      expect(WEATHER_SHADER_F16_WGSL).toBe(buildWeatherShaderWgsl(true));
      expect(WEATHER_SHADER_F16_WGSL).toContain('enable f16;');
      expect(WEATHER_HDR_CAP).toBe(1.6);

      pass.destroy();
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });

  it('packs world-coupled 3D wind/pitch/azimuth uniforms, draws approaching storm fronts, and keeps coupled=0 clean', () => {
    const spec = makeSpec();
    const state = createWeatherVisualState();
    const az = Math.PI / 3;
    evaluateWeatherVisualInto(
      spec,
      12_000,
      0,
      15,
      1_000,
      Math.PI / 6,
      makeSample({
        precipKind: 'none',
        precipRate: 0,
        stormCellDistM: 3_000,
        stormAzRad: az,
        coupledStrength: 1,
      }),
      null,
      state,
      false,
      0.35,
      0,
    );
    expect(state.coupledStrength).toBe(1);
    expect(state.stormIntensity).toBeGreaterThan(0.8);
    expect(state.stormAzRad).toBeCloseTo(az, 6);
    expect(state.camFwdS).toBeCloseTo(Math.cos(Math.PI / 6), 6);
    expect(state.camFwdU).toBeCloseTo(Math.sin(Math.PI / 6), 6);
    expect(state.camPitchRad).toBeCloseTo(0.35, 6);

    const buf = new Float32Array(WEATHER_UNIFORM_FLOATS);
    packWeatherUniforms(buf, state, 15, 1_000, 0.4, spec.star.colorRGB);
    expect(buf[17]).toBeCloseTo(Math.cos(az), 5);
    expect(buf[18]).toBeCloseTo(Math.sin(az), 5);
    expect(buf[20]).toBe(1);
    expect(buf[21]).toBeCloseTo(Math.cos(Math.PI / 6), 5);
    expect(buf[22]).toBeCloseTo(Math.sin(Math.PI / 6), 5);
    expect(buf[23]).toBeCloseTo(0.35, 5);

    // Non-finite coupled/azimuth/pitch inputs sanitize cleanly.
    evaluateWeatherVisualInto(
      spec,
      12_000,
      0,
      15,
      1_000,
      0,
      makeSample({
        stormAzRad: Number.NaN,
        coupledStrength: Number.POSITIVE_INFINITY,
      }),
      null,
      state,
      false,
      Number.NaN,
      0,
    );
    expect(state.coupledStrength).toBe(0);
    expect(state.stormAzRad).toBeNull();
    expect(state.camPitchRad).toBe(0);

    const pass = createWeatherPass() as WeatherPass;
    expect(pass.coupledStorms).toBe(false);
    pass.setCoupledStorms(true);
    expect(pass.coupledStorms).toBe(true);
    pass.setCoupledStorms(false);
    expect(pass.coupledStorms).toBe(false);
  });

  it('specializes render pipelines asynchronously by precip kind/wet/flash while preserving fallback and destroy safety', async () => {
    expect(WEATHER_SHADER_WGSL).toContain('override W_USE_SPEC: bool = false;');
    expect(WEATHER_SHADER_WGSL).toContain('override W_KIND: u32 = 0u;');
    expect(WEATHER_SHADER_WGSL).toContain('override W_HAS_WET: bool = false;');
    expect(WEATHER_SHADER_WGSL).toContain('override W_HAS_FLASH: bool = false;');
    expect(WEATHER_SHADER_WGSL).toContain('override W_COUPLED: bool = false;');
    expect(WEATHER_SHADER_WGSL).toContain('override W_LOW_QUALITY: bool = false;');

    const rainSrc = WEATHER_SHADER_WGSL.slice(
      WEATHER_SHADER_WGSL.indexOf('fn rainLayer('),
      WEATHER_SHADER_WGSL.indexOf('fn snowLayer('),
    );
    expect(rainSrc.indexOf('if (r0 > 0.30)')).toBeLessThan(rainSrc.indexOf('0x9e3779b9u'));
    expect(rainSrc.indexOf('if (dx >= 0.038)')).toBeLessThan(rainSrc.indexOf('sin('));

    const snowSrc = WEATHER_SHADER_WGSL.slice(
      WEATHER_SHADER_WGSL.indexOf('fn snowLayer('),
      WEATHER_SHADER_WGSL.indexOf('fn dustLayer('),
    );
    expect(snowSrc.indexOf('if (r0 > 0.22)')).toBeLessThan(snowSrc.indexOf('0x85ebca6bu'));
    expect(snowSrc.indexOf('if (dist2 >= 0.0081)')).toBeLessThan(snowSrc.indexOf('sqrt(dist2)'));

    const fsSrc = WEATHER_SHADER_WGSL.slice(WEATHER_SHADER_WGSL.indexOf('fn fs('));
    expect(fsSrc.indexOf('(1.0 - uv.y) >= 0.92')).toBeLessThan(
      fsSrc.indexOf('textureLoad(depthTex'),
    );

    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };

    try {
      const pendingSpecs: Array<{
        desc: GPURenderPipelineDescriptor;
        resolve: (p: GPURenderPipeline) => void;
        reject: (e: Error) => void;
      }> = [];
      const dispatched: unknown[] = [];

      const asyncDevice = {
        createShaderModule: () => ({}) as GPUShaderModule,
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBuffer: () => ({ destroy: () => {} }) as unknown as GPUBuffer,
        createBindGroup: () => ({}) as GPUBindGroup,
        queue: { writeBuffer: () => {} },
        createRenderPipelineAsync: (desc: GPURenderPipelineDescriptor) => {
          if (!desc.fragment?.constants) {
            return Promise.resolve({
              base: desc.label,
            } as unknown as GPURenderPipeline);
          }
          return new Promise<GPURenderPipeline>((resolve, reject) => {
            pendingSpecs.push({ desc, resolve, reject });
          });
        },
      } as unknown as GPUDevice;

      const pass = createWeatherPass() as WeatherPass;
      const ring = debugRing();
      await pass.init(asyncDevice, ring);
      expect(pendingSpecs).toHaveLength(0);

      const encodeStandalone = () => {
        pass.encode({
          device: asyncDevice,
          encoder: {
            beginRenderPass: () => ({
              setPipeline: (p: unknown) => dispatched.push(p),
              setBindGroup: () => {},
              draw: () => {},
              end: () => {},
            }),
          } as unknown as GPUCommandEncoder,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          view: new FakeView() as unknown as FrameContext['view'],
          origin: { absS: 0, u: 0, h: 10 },
          ring,
          timeS: 1,
          quality: 'high',
          width: 1280,
          height: 720,
        });
      };

      // Rain-only compiles specialized pipeline asynchronously; second encode deduplicates.
      pass.setDebugOverride({
        precipKind: 'rain',
        precipRate: 0.8,
        wetSurface: 0,
        lightningFlash: 0,
      });
      encodeStandalone();
      encodeStandalone();
      expect(pendingSpecs).toHaveLength(1);
      expect(pendingSpecs[0]?.desc.fragment?.constants).toEqual({
        W_USE_SPEC: 1,
        W_KIND: 1,
        W_HAS_WET: 0,
        W_HAS_FLASH: 0,
        W_COUPLED: 0,
        W_LOW_QUALITY: 0,
      });
      expect(pendingSpecs[0]?.desc.depthStencil).toBeUndefined();

      const rainPipe = { kind: 'rain-spec' } as unknown as GPURenderPipeline;
      pendingSpecs[0]?.resolve(rainPipe);
      await Promise.resolve();
      encodeStandalone();
      expect(dispatched.at(-1)).toBe(rainPipe);

      // Coalesced ro-depth flash-only (precipRate=0) folds W_KIND to 0 and attaches READ_ONLY_DEPTH_STENCIL.
      pass.setDebugOverride({
        precipKind: 'snow',
        precipRate: 0,
        wetSurface: 0,
        lightningFlash: 0.12,
      });
      pass.encode({
        device: asyncDevice,
        encoder: {} as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: new FakeView() as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 10 },
        ring,
        timeS: 2,
        quality: 'high',
        width: 1280,
        height: 720,
        sharedColorPass: {
          hasDepth: true,
          hasReadOnlyDepth: true,
          encoder: {
            setPipeline: (p: unknown) => dispatched.push(p),
            setBindGroup: () => {},
            draw: () => {},
          } as unknown as GPURenderPassEncoder,
        },
      } as unknown as FrameContext);
      expect(pendingSpecs).toHaveLength(2);
      expect(pendingSpecs[1]?.desc.fragment?.constants).toEqual({
        W_USE_SPEC: 1,
        W_KIND: 0,
        W_HAS_WET: 0,
        W_HAS_FLASH: 1,
        W_COUPLED: 0,
        W_LOW_QUALITY: 0,
      });
      expect(pendingSpecs[1]?.desc.depthStencil?.depthWriteEnabled).toBe(false);

      // Rejection keeps fallback without throwing unhandledRejection.
      pendingSpecs[1]?.reject(new Error('transient compile failure'));
      await Promise.resolve();

      // Destroy cancels any stale in-flight specialization.
      pass.setDebugOverride({
        precipKind: 'dust',
        precipRate: 0.6,
        wetSurface: 0,
        lightningFlash: 0,
      });
      encodeStandalone();
      expect(pendingSpecs).toHaveLength(3);
      expect(pass.pendingSpecializedPipelineCount).toBe(1);
      const waitDestroy = pass.waitForPendingPipelines();
      pass.destroy();
      await waitDestroy;
      expect(pass.pendingSpecializedPipelineCount).toBe(0);
      pendingSpecs[2]?.resolve({ kind: 'stale-dust' } as unknown as GPURenderPipeline);
      await Promise.resolve();
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });

  it('enforces strict density <= 0.05 vacuum honesty, shader-f16 selection, reducedMotion uniform freeze & standalone viewport', async () => {
    expect(WEATHER_VACUUM_DENSITY_CUTOFF).toBe(0.05);
    const spec = makeSpec();
    const thinVac = { ...spec, atmosphere: { ...spec.atmosphere, density: 0.05 } };
    const state = evaluateWeatherVisualInto(
      thinVac,
      12_000,
      0,
      10,
      1_000,
      0,
      makeSample({ precipKind: 'rain', precipRate: 0.95, airDensity: 0.9 }),
      null,
      createWeatherVisualState(),
      false,
    );
    expect(state.precipKindCode).toBe(0);
    expect(state.precipRate).toBe(0);
    expect(state.wetSurface).toBe(0);
    expect(state.lightningFlash).toBe(0);

    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 0x40, COPY_DST: 0x08 };
    try {
      const uniformWrites: Float32Array[] = [];
      let lastViewport: number[] | null = null;
      const fakeDevice = {
        features: new Set(['shader-f16']),
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: () => Promise.resolve({}),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: {
          writeBuffer: (_b: unknown, _o: number, data: Float32Array) => {
            uniformWrites.push(new Float32Array(data));
          },
        },
      } as unknown as GPUDevice;

      const pass = new WeatherPass({ reducedMotion: true });
      await pass.init(fakeDevice, spec);
      expect(pass.usingF16).toBe(true);
      expect(pass.reducedMotion).toBe(true);
      pass.setDebugOverride({ precipKind: 'rain', precipRate: 0.8, wetSurface: 0.5 });

      const rp = {
        setViewport: (x: number, y: number, w: number, h: number) => {
          lastViewport = [x, y, w, h];
        },
        setScissorRect: () => {},
        setPipeline: () => {},
        setBindGroup: () => {},
        draw: () => {},
        end: () => {},
      };
      const baseCtx = {
        device: fakeDevice,
        encoder: { beginRenderPass: () => rp },
        colorView: {},
        depthView: {},
        frameUniforms: {},
        view: new FakeView() as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 10 },
        ring: spec,
        timeS: 10,
        quality: 'high',
        width: 1280,
        height: 720,
        targets: { internalWidth: 960, internalHeight: 540 },
      } as unknown as FrameContext;

      pass.encode(baseCtx);
      expect(pass.lastUploadedBytes).toBe(96);
      pass.encode({ ...baseCtx, timeS: 610 } as unknown as FrameContext);
      expect(lastViewport).toEqual([0, 0, 960, 540]);
      // Wrapped time slot [7] is frozen at exactly 0 under reducedMotion across +600 s,
      // and bit-exact uniform dedup skips the redundant 2nd writeBuffer (0 uploaded bytes).
      expect(uniformWrites.length).toBe(1);
      expect(uniformWrites[0]?.[7]).toBe(0);
      expect(pass.lastUploadedBytes).toBe(0);

      await pass.waitForPendingPipelines();
      expect(pass.pendingSpecializedPipelineCount).toBe(0);
      pass.destroy();
      expect(pass.usingF16).toBe(false);
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });

  it('specializes W_LOW_QUALITY and W_COUPLED pipelines and preserves vertex-hoisted flat varyings, depth gate, and zero-alpha discard (#5409)', async () => {
    for (const src of [WEATHER_SHADER_WGSL, WEATHER_SHADER_F16_WGSL]) {
      expect(src).toContain('@interpolate(flat, either) motion: vec4<f32>');
      expect(src).toContain('@interpolate(flat, either) fallPhase: vec4<f32>');
      expect(src).toContain('REVERSED_Z_NEAR_M / 140.0');
      expect(src).toContain('discard;');
      const fsSrc = src.slice(src.indexOf('fn fs('));
      expect(fsSrc.indexOf('REVERSED_Z_NEAR_M / 140.0')).toBeLessThan(
        fsSrc.indexOf('unprojectReversedZ(ndc, depth'),
      );
    }

    const compiledConstants: Array<Record<string, number>> = [];
    const device = {
      features: new Set<string>(),
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createBuffer: () => ({ destroy: () => {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: { writeBuffer: () => {} },
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        if (desc.fragment?.constants) {
          compiledConstants.push({ ...(desc.fragment.constants as Record<string, number>) });
        }
        return {} as GPURenderPipeline;
      },
    } as unknown as GPUDevice;

    const pass = createWeatherPass() as WeatherPass;
    const ring = debugRing();
    await pass.init(device, ring);

    const encodeAt = (quality: 'low' | 'high', coupled: boolean) => {
      pass.setCoupledStorms(coupled);
      pass.setDebugOverride({
        precipKind: 'rain',
        precipRate: 0.8,
        wetSurface: 0.6,
        lightningFlash: 0,
      });
      pass.encode({
        device,
        encoder: {
          beginRenderPass: () => ({
            setViewport: () => {},
            setScissorRect: () => {},
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {},
            end: () => {},
          }),
        } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: new FakeView() as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 40 },
        ring,
        timeS: 2,
        quality,
        width: 1920,
        height: 1080,
      });
    };

    encodeAt('low', false);
    encodeAt('high', false);
    encodeAt('low', true);
    await pass.waitForPendingPipelines();

    expect(compiledConstants).toEqual([
      { W_USE_SPEC: 1, W_KIND: 1, W_HAS_WET: 1, W_HAS_FLASH: 0, W_COUPLED: 0, W_LOW_QUALITY: 1 },
      { W_USE_SPEC: 1, W_KIND: 1, W_HAS_WET: 1, W_HAS_FLASH: 0, W_COUPLED: 0, W_LOW_QUALITY: 0 },
      { W_USE_SPEC: 1, W_KIND: 1, W_HAS_WET: 1, W_HAS_FLASH: 0, W_COUPLED: 1, W_LOW_QUALITY: 1 },
    ]);

    pass.destroy();
  });
});
