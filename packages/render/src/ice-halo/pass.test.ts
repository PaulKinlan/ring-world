import { PASS_ORDER, type RingSpec } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { SKY_PASS_ORDER } from '../sky/pass.ts';
import {
  computeIceHaloStrength,
  computeParhelionCos,
  computeSundogStrength,
  createIceHaloPackScratch,
  ICE_HALO_COS,
  ICE_HALO_MAX_HDR_CAP,
  ICE_HALO_MIN_AIR_DENSITY,
  ICE_HALO_MIN_DOT_FWD,
  ICE_HALO_MIN_SUN_VIS,
  ICE_HALO_UNIFORM_FLOATS,
  type IceHaloSkipReason,
  packIceHaloUniformsInto,
} from './model.ts';
import createIceHaloPass, {
  flag,
  ICE_HALO_PASS_ORDER,
  ICE_HALO_SHADER_WGSL,
  type IceHaloPass,
} from './pass.ts';

function makeMockGpuHarness() {
  let writeBufferCalls = 0;
  let drawCalls = 0;
  let beginPassCalls = 0;
  const fakeDevice = {
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: () => ({ destroy: () => {} }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: () => {
        writeBufferCalls++;
      },
    },
  } as unknown as GPUDevice;

  const makeCtx = (
    opts: {
      timeS?: number;
      yaw?: number;
      pitch?: number;
      h?: number;
      sharedHasDepth?: boolean;
      width?: number;
      height?: number;
    } = {},
  ) =>
    ({
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: opts.h ?? 650,
        yaw: opts.yaw ?? 0,
        pitch: opts.pitch ?? 0.35,
        fovRad: 1.2,
      },
      timeS: opts.timeS ?? 0,
      width: opts.width ?? 1920,
      height: opts.height ?? 1080,
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: {
        beginRenderPass: () => {
          beginPassCalls++;
          return {
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              drawCalls++;
            },
            end: () => {},
          };
        },
      },
      sharedColorPass: opts.sharedHasDepth
        ? {
            hasDepth: true,
            hasReadOnlyDepth: true,
            encoder: {
              setViewport: () => {},
              setScissorRect: () => {},
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {
                drawCalls++;
              },
            },
          }
        : undefined,
    }) as unknown as Parameters<IceHaloPass['encode']>[0];

  return {
    fakeDevice,
    makeCtx,
    getCounts: () => ({ writeBufferCalls, drawCalls, beginPassCalls }),
    resetCounts: () => {
      writeBufferCalls = 0;
      drawCalls = 0;
      beginPassCalls = 0;
    },
  };
}

describe('IceHaloPass (Node unit)', () => {
  it('auto-discovers behind ?flags=ice-halo at order 267 after sky and before scene-copy/atmosphere', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'ice-halo');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(ICE_HALO_PASS_ORDER).toBe(SKY_PASS_ORDER + 7);
    expect(ICE_HALO_PASS_ORDER).toBeGreaterThan(SKY_PASS_ORDER);
    expect(ICE_HALO_PASS_ORDER).toBeLessThan(PASS_ORDER.water);
    expect(ICE_HALO_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'ice-halo')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'ice-halo')).toBe(true);
  });

  it('computes physical altitude/climate strength, parhelia elevation curves, and strict fast-skips', () => {
    const ring = debugRing();
    const coolRing: RingSpec = {
      ...ring,
      star: { ...ring.star, luminositySun: 0.4 },
    };
    const hotRing: RingSpec = {
      ...ring,
      star: { ...ring.star, luminositySun: 2.0 },
    };
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: ICE_HALO_MIN_AIR_DENSITY },
    };
    const oneillEnclosed: RingSpec = {
      ...ring,
      ends: 'caps',
      light: {
        kind: 'artificial',
        artificial: { kind: 'axis-line', dayLengthS: 86_400, phase: 0, condition: 1 },
      },
    };
    const oneillBanded: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
    };

    // High-altitude (> 350 m AGL) & cooler stars (at equal haze/ocean) strengthen halo gracefully.
    const seaLevel = computeIceHaloStrength(ring, 20, 1.0, 0.35);
    const highFlight = computeIceHaloStrength(ring, 900, 1.0, 0.35);
    const coolHigh = computeIceHaloStrength(coolRing, 900, 1.0, 0.35);
    const hotHigh = computeIceHaloStrength(hotRing, 900, 1.0, 0.35);
    expect(highFlight).toBeGreaterThan(seaLevel);
    expect(coolHigh).toBeGreaterThan(hotHigh);
    expect(coolHigh).toBeLessThanOrEqual(1);

    // Sundogs peak at low-to-mid sun elevation and vanish near zenith.
    const lowSunDog = computeSundogStrength(highFlight, 0.25);
    const zenithDog = computeSundogStrength(highFlight, 0.92);
    expect(lowSunDog).toBeGreaterThan(0.2);
    expect(zenithDog).toBe(0);

    // Parhelion angle widens slightly as solar elevation increases.
    const cosHorizon = computeParhelionCos(0.05);
    const cosMid = computeParhelionCos(0.65);
    expect(cosHorizon).toBeCloseTo(ICE_HALO_COS, 2);
    expect(cosMid).toBeLessThan(cosHorizon);

    // Pack & skip assertions.
    const uniforms = new Float32Array(ICE_HALO_UNIFORM_FLOATS);
    const scratch = createIceHaloPackScratch();
    const res = {
      skip: false,
      reason: 'ok' as IceHaloSkipReason,
      haloStrength: 0,
      sundogStrength: 0,
      sunVisible: 0,
      dotFwd: 0,
    };
    const baseView = { ts0: 0, s: 0, u: 0, h: 750, yaw: 0, pitch: 0.28, fovRad: 1.2 };
    const lowSunDir = [Math.cos(0.32), 0, Math.sin(0.32)] as const;

    // 1. Airless skip.
    packIceHaloUniformsInto(
      uniforms,
      vacuumRing,
      baseView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: lowSunDir, sunVisible: 1 },
      res,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('vacuum');

    // 2. Deep night skip.
    packIceHaloUniformsInto(
      uniforms,
      ring,
      baseView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: lowSunDir, sunVisible: ICE_HALO_MIN_SUN_VIS },
      res,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('night');

    // 3. Behind-camera skip (yaw = pi looks opposite +x sunDir).
    packIceHaloUniformsInto(
      uniforms,
      ring,
      { ...baseView, yaw: Math.PI },
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: lowSunDir, sunVisible: 1 },
      res,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('behind-camera');
    expect(res.dotFwd).toBeLessThanOrEqual(ICE_HALO_MIN_DOT_FWD);

    // 4. Below-horizon skip.
    packIceHaloUniformsInto(
      uniforms,
      ring,
      baseView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: [0.98, 0, -0.15], sunVisible: 1 },
      res,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('below-horizon');

    // 5. Enclosed O'Neill cylinder skips, while Option B banded cylinder (bands = 6, natural sun) packs cleanly!
    packIceHaloUniformsInto(
      uniforms,
      oneillEnclosed,
      baseView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: lowSunDir, sunVisible: 1 },
      res,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('cylinder-enclosed');

    packIceHaloUniformsInto(
      uniforms,
      oneillBanded,
      baseView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: lowSunDir, sunVisible: 1 },
      res,
    );
    expect(res.skip).toBe(false);
    expect(res.reason).toBe('ok');

    // 6. Active daylight pack: verify left-handed Arcward camRight = (0, 1, 0) at yaw = 0
    //    and exact 0-byte reducedMotion freeze across advancing timeS.
    packIceHaloUniformsInto(
      uniforms,
      ring,
      baseView,
      1920,
      1080,
      12.3,
      true,
      scratch,
      { sunDir: lowSunDir, sunVisible: 1 },
      res,
    );
    expect(res.skip).toBe(false);
    expect(res.reason).toBe('ok');
    expect(uniforms[4]).toBeCloseTo(0, 6);
    expect(uniforms[5]).toBeCloseTo(1, 6);
    expect(uniforms[6]).toBeCloseTo(0, 6);
    expect(uniforms[11]).toBe(0);
    expect(uniforms[23]).toBeLessThanOrEqual(ICE_HALO_MAX_HDR_CAP);
    const snap = new Uint8Array(uniforms.buffer.slice(0));

    packIceHaloUniformsInto(
      uniforms,
      ring,
      baseView,
      1920,
      1080,
      987.6,
      true,
      scratch,
      { sunDir: lowSunDir, sunVisible: 1 },
      res,
    );
    expect(new Uint8Array(uniforms.buffer)).toEqual(snap);
  });

  it('fast-skips with 0 GPU work on night/behind/inactive, coalesces into sharedColorPass, and audits WGSL', async () => {
    expect(ICE_HALO_SHADER_WGSL).toContain('fn vs(');
    expect(ICE_HALO_SHADER_WGSL).toContain('fn fs(');
    expect(ICE_HALO_SHADER_WGSL).toContain('IH_COS_R');
    expect(ICE_HALO_SHADER_WGSL).toContain('IH_COS_B');
    expect(ICE_HALO_SHADER_WGSL).not.toContain('pow(');
    expect(ICE_HALO_SHADER_WGSL).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);

    const pass = createIceHaloPass() as IceHaloPass;
    pass.encode({} as never);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const ring = debugRing();
    const harness = makeMockGpuHarness();
    await pass.init(harness.fakeDevice, ring);

    // Midnight on debugRing -> 0-draw night skip.
    const midnightS = timeForDayFraction(ring, 0, 0.0);
    pass.encode(harness.makeCtx({ timeS: midnightS, pitch: 0.4 }));
    expect(pass.lastSkipReason).toBe('night');
    expect(pass.lastDrawCalls).toBe(0);
    expect(harness.getCounts()).toEqual({ writeBufferCalls: 0, drawCalls: 0, beginPassCalls: 0 });

    // Dormant inactive -> 0-draw skip.
    pass.setActive(false);
    pass.encode(harness.makeCtx({ timeS: timeForDayFraction(ring, 0, 0.5), pitch: 1.2 }));
    expect(pass.lastSkipReason).toBe('inactive');
    expect(harness.getCounts()).toEqual({ writeBufferCalls: 0, drawCalls: 0, beginPassCalls: 0 });
    pass.setActive(true);

    // Sunlit facing sun with sharedColorPass.hasDepth -> coalesces with 0 extra render passes.
    pass.setDebugOverride({ sunDir: [Math.cos(0.32), 0, Math.sin(0.32)], sunVisible: 1 });
    pass.encode(harness.makeCtx({ yaw: 0, pitch: 0.3, h: 800, sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(harness.getCounts().drawCalls).toBe(1);
    expect(harness.getCounts().beginPassCalls).toBe(0);

    // Lifecycle & mid-init destroy cancellation.
    pass.destroy();
    pass.destroy();

    let triggerResolve: () => void = () => {};
    const slowDevice = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          triggerResolve = () => resolve({});
        }),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
    } as unknown as GPUDevice;

    const initPromise = pass.init(slowDevice, ring);
    pass.destroy();
    triggerResolve();
    await initPromise;
    pass.encode(harness.makeCtx());
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
  });
});
