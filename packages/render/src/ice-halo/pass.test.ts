import { PASS_ORDER, type RingSpec } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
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
  wrapIceHaloAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import createIceHaloPass, {
  buildIceHaloShaderWgsl,
  flag,
  ICE_HALO_PASS_ORDER,
  ICE_HALO_SHADER_F16_WGSL,
  ICE_HALO_SHADER_WGSL,
  type IceHaloPass,
} from './pass.ts';

function makeMockGpuHarness(opts: { readonly shaderF16?: boolean } = {}) {
  let writeBufferCalls = 0;
  let drawCalls = 0;
  let beginPassCalls = 0;
  let standaloneViewport: readonly number[] | null = null;
  let standaloneScissor: readonly number[] | null = null;
  const shaderCodes: string[] = [];
  const pipelineConstants: Array<Record<string, number> | undefined> = [];
  const usedPipelines: Array<unknown> = [];
  const passDescs: Array<unknown> = [];
  const fakeDevice = {
    features: {
      has: (feat: string) => Boolean(opts.shaderF16 && feat === 'shader-f16'),
    },
    createShaderModule: (desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return {};
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async (desc: {
      label?: string;
      fragment?: { constants?: Record<string, number> };
    }) => {
      pipelineConstants.push(desc?.fragment?.constants);
      return { label: desc?.label ?? 'mock-pipe', constants: desc?.fragment?.constants };
    },
    createBuffer: () => ({ destroy: () => {} }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: () => {
        writeBufferCalls++;
      },
    },
  } as unknown as GPUDevice;

  const makeCtx = (
    ctxOpts: {
      timeS?: number;
      yaw?: number;
      pitch?: number;
      h?: number;
      sharedHasDepth?: boolean;
      width?: number;
      height?: number;
      internalWidth?: number;
      internalHeight?: number;
    } = {},
  ) =>
    ({
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: ctxOpts.h ?? 650,
        yaw: ctxOpts.yaw ?? 0,
        pitch: ctxOpts.pitch ?? 0.35,
        fovRad: 1.2,
      },
      timeS: ctxOpts.timeS ?? 0,
      width: ctxOpts.width ?? 1920,
      height: ctxOpts.height ?? 1080,
      targets:
        ctxOpts.internalWidth !== undefined || ctxOpts.internalHeight !== undefined
          ? { internalWidth: ctxOpts.internalWidth, internalHeight: ctxOpts.internalHeight }
          : undefined,
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: {
        beginRenderPass: (desc: unknown) => {
          beginPassCalls++;
          passDescs.push(desc);
          return {
            setViewport: (x: number, y: number, w: number, h: number) => {
              standaloneViewport = [x, y, w, h];
            },
            setScissorRect: (x: number, y: number, w: number, h: number) => {
              standaloneScissor = [x, y, w, h];
            },
            setPipeline: (p: unknown) => {
              usedPipelines.push(p);
            },
            setBindGroup: () => {},
            draw: () => {
              drawCalls++;
            },
            end: () => {},
          };
        },
      },
      sharedColorPass: ctxOpts.sharedHasDepth
        ? {
            hasDepth: true,
            hasReadOnlyDepth: true,
            encoder: {
              setViewport: () => {},
              setScissorRect: () => {},
              setPipeline: (p: unknown) => {
                usedPipelines.push(p);
              },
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
    shaderCodes,
    pipelineConstants,
    usedPipelines,
    passDescs,
    getStandaloneViewport: () => standaloneViewport,
    getStandaloneScissor: () => standaloneScissor,
    getCounts: () => ({ writeBufferCalls, drawCalls, beginPassCalls }),
    resetCounts: () => {
      writeBufferCalls = 0;
      drawCalls = 0;
      beginPassCalls = 0;
      usedPipelines.length = 0;
    },
  };
}

describe('IceHaloPass (Node unit)', () => {
  it('auto-discovers behind ?flags=ice-halo at order 267 after sky and before scene-copy/atmosphere', () => {
    const all = [{ id: 'ice-halo', module: localPassModule }] satisfies PassEntry[];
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
      false,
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
      false,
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
      false,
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
      false,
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
      false,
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
      false,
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
      false,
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
      false,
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

  it('gates shader-f16 vs pure-f32 fallback, specializes IH_HAS_SUNDOG, and sets standalone dynamic-resolution viewport with cached #passDesc', async () => {
    const f32Wgsl = buildIceHaloShaderWgsl(false);
    const f16Wgsl = buildIceHaloShaderWgsl(true);
    expect(f32Wgsl).toBe(ICE_HALO_SHADER_WGSL);
    expect(f16Wgsl).toBe(ICE_HALO_SHADER_F16_WGSL);
    expect(f32Wgsl).toContain('clampIceHaloHdr(');
    expect(f16Wgsl).toContain('clampIceHaloHdr(');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('exp2(');
    expect(f16Wgsl).not.toContain('pow(');
    expect(f16Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);
    expect(f16Wgsl).not.toMatch(/\bdiscard\s*;/);
    expect(f32Wgsl).toContain('override IH_USE_SPEC');
    expect(f32Wgsl).toContain('override IH_HAS_SUNDOG');

    const ring = debugRing();
    // 1. Device without shader-f16 uses pure-f32 fallback shader.
    const f32Pass = createIceHaloPass() as IceHaloPass;
    const hF32 = makeMockGpuHarness({ shaderF16: false });
    await f32Pass.init(hF32.fakeDevice, ring);
    expect(hF32.shaderCodes[0]).not.toContain('enable f16;');
    f32Pass.setDebugOverride({ sunDir: [Math.cos(0.32), 0, Math.sin(0.32)], sunVisible: 1 });
    f32Pass.encode(hF32.makeCtx({ internalWidth: 1280, internalHeight: 720, pitch: 0.3 }));
    expect(f32Pass.lastUploadedBytes).toBeGreaterThan(0);
    f32Pass.encode(hF32.makeCtx({ internalWidth: 1280, internalHeight: 720, pitch: 0.3 }));
    expect(f32Pass.lastUploadedBytes).toBe(0);
    expect(hF32.getCounts().writeBufferCalls).toBe(1);
    expect(hF32.getStandaloneViewport()).toEqual([0, 0, 1280, 720]);
    expect(hF32.getStandaloneScissor()).toEqual([0, 0, 1280, 720]);
    expect(hF32.passDescs).toHaveLength(2);
    expect(hF32.passDescs[0]).toBe(hF32.passDescs[1]);
    f32Pass.destroy();

    // 2. Device with shader-f16 selects specialized IH_HAS_SUNDOG=1 vs IH_HAS_SUNDOG=0 pipelines.
    const f16Pass = createIceHaloPass() as IceHaloPass;
    const hF16 = makeMockGpuHarness({ shaderF16: true });
    await f16Pass.init(hF16.fakeDevice, ring);
    expect(hF16.shaderCodes[0]).toContain('enable f16;');
    expect(hF16.pipelineConstants).toEqual([
      { IH_USE_SPEC: 0 },
      { IH_USE_SPEC: 1, IH_HAS_SUNDOG: 0 },
      { IH_USE_SPEC: 1, IH_HAS_SUNDOG: 1 },
    ]);

    f16Pass.setDebugOverride({
      sunDir: [Math.cos(0.32), 0, Math.sin(0.32)],
      sunVisible: 1,
      haloStrength: 0.9,
      sundogStrength: 0.85,
    });
    f16Pass.encode(hF16.makeCtx({ pitch: 0.3, sharedHasDepth: true }));
    f16Pass.setDebugOverride({
      sunDir: [Math.cos(0.32), 0, Math.sin(0.32)],
      sunVisible: 1,
      haloStrength: 0.9,
      sundogStrength: 0,
    });
    f16Pass.encode(hF16.makeCtx({ pitch: 0.3, sharedHasDepth: true }));
    expect((hF16.usedPipelines[0] as { label: string }).label).toBe('ice-halo-sundog');
    expect((hF16.usedPipelines[1] as { label: string }).label).toBe('ice-halo-nosundog');
    expect(f16Pass.usingF16).toBe(true);
    f16Pass.destroy();
  });

  it('handles extreme ts0 overflow, negative timeS wrapping, trimmed mixed-case wrecked, f16->f32 fallback, and coalesced encode without standalone views', async () => {
    const ring = debugRing();
    const wrapped = wrapIceHaloAbsS({ ts0: 1e305, s: 55.25 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);

    const uniforms = new Float32Array(ICE_HALO_UNIFORM_FLOATS);
    const scratch = createIceHaloPackScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as IceHaloSkipReason,
      haloStrength: 0,
      sundogStrength: 0,
      sunVisible: 0,
      dotFwd: 0,
    };
    const lowSunDir = [Math.cos(0.32), 0, Math.sin(0.32)] as const;
    packIceHaloUniformsInto(
      uniforms,
      ring,
      { ts0: 1e305, s: 55.25, u: 0, h: 750, yaw: 0, pitch: 0.28, fovRad: 1.2 },
      1280,
      720,
      -42.5,
      false,
      scratch,
      { sunDir: lowSunDir, sunVisible: 1 },
      res,
      false,
    );
    expect(res.skip).toBe(false);
    expect(uniforms[11]).toBeGreaterThanOrEqual(0);
    expect(uniforms[11]).toBeLessThan(3600);

    const wreckedMixed = { ...ring, condition: ' WRECKED ' } as unknown as RingSpec;
    packIceHaloUniformsInto(
      uniforms,
      wreckedMixed,
      { ts0: 0, s: 0, u: 0, h: 750, yaw: 0, pitch: 0.28, fovRad: 1.2 },
      1280,
      720,
      10,
      false,
      scratch,
      { sunDir: lowSunDir, sunVisible: 1 },
      res,
      false,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('wrecked');

    let attempts = 0;
    let writes = 0;
    const f16FallbackDev = {
      features: { has: (feat: string) => feat === 'shader-f16' },
      createShaderModule: ({ code }: { code: string }) => ({ code }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: { vertex: { module: { code: string } } }) => {
        attempts++;
        if (desc.vertex.module.code.includes('enable f16;')) {
          throw new Error('simulated f16 compile rejection');
        }
        return { label: 'f32-fallback' };
      },
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: () => {
          writes++;
        },
      },
    } as unknown as GPUDevice;

    const pass = createIceHaloPass() as IceHaloPass;
    await pass.init(f16FallbackDev, ring);
    expect(attempts).toBe(4); // 1 rejected f16 + 3 f32 pipelines
    expect(pass.usingF16).toBe(false);

    // Coalesced sharedColorPass succeeds without standalone colorView/depthView/encoder.
    pass.setDebugOverride({ sunDir: lowSunDir, sunVisible: 1 });
    let sharedDraws = 0;
    pass.encode({
      view: { ts0: 0, s: 0, u: 0, h: 750, yaw: 0, pitch: 0.28, fovRad: 1.2, timeS: 10 },
      timeS: 10,
      width: 1280,
      height: 720,
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {
            sharedDraws++;
          },
        },
      },
    } as unknown as Parameters<IceHaloPass['encode']>[0]);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(sharedDraws).toBe(1);
    expect(writes).toBe(1);

    // Missing beginRenderPass skips cleanly before writeBuffer.
    pass.encode({
      view: { ts0: 0, s: 0, u: 0, h: 750, yaw: 0, pitch: 0.28, fovRad: 1.2, timeS: 20 },
      timeS: 20,
      width: 1280,
      height: 720,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {},
    } as unknown as Parameters<IceHaloPass['encode']>[0]);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writes).toBe(1);

    pass.destroy();
  });
});
