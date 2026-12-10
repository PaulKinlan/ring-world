import { PASS_ORDER, type RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { SKY_PASS_ORDER } from '../sky/pass.ts';
import {
  computeNoctilucentEclipseBell,
  computeNoctilucentTwilightBell,
  createNoctilucentPackScratch,
  NOCTILUCENT_DAYLIGHT_SKIP_SUN_Z,
  NOCTILUCENT_MAX_HDR_CAP,
  NOCTILUCENT_MIN_AIR_DENSITY,
  NOCTILUCENT_NIGHT_SKIP_SUN_Z,
  NOCTILUCENT_UNIFORM_BYTES,
  NOCTILUCENT_UNIFORM_FLOATS,
  type NoctilucentSkipReason,
  packNoctilucentUniformsInto,
  wrapNoctilucentAbsS,
} from './model.ts';
import createNoctilucentPass, {
  buildNoctilucentShaderWgsl,
  flag,
  NOCTILUCENT_PASS_ORDER,
  NOCTILUCENT_SHADER_F16_WGSL,
  NOCTILUCENT_SHADER_WGSL,
  type NoctilucentPass,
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
    opts: { timeS?: number; yaw?: number; pitch?: number; sharedHasDepth?: boolean } = {},
  ) =>
    ({
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: 180,
        yaw: opts.yaw ?? 0,
        pitch: opts.pitch ?? 0.2,
        fovRad: 1.2,
      },
      timeS: opts.timeS ?? 0,
      width: 1920,
      height: 1080,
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
    }) as unknown as Parameters<NoctilucentPass['encode']>[0];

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

describe('NoctilucentPass (Node unit)', () => {
  it('auto-discovers behind ?flags=noctilucent at order 266 after sky and before water/atmosphere', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'noctilucent');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(NOCTILUCENT_PASS_ORDER).toBe(SKY_PASS_ORDER + 6);
    expect(NOCTILUCENT_PASS_ORDER).toBeGreaterThan(SKY_PASS_ORDER);
    expect(NOCTILUCENT_PASS_ORDER).toBeLessThan(PASS_ORDER.water);
    expect(NOCTILUCENT_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'noctilucent')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'noctilucent')).toBe(true);
  });

  it('computes twilight/eclipse bells, left-handed camRight, Option B cylinder support, fast-skips, and 0-byte reducedMotion freeze', () => {
    // Twilight elevation bell: peaks in blue hour (-0.07), strictly 0 in daylight and deep midnight.
    expect(computeNoctilucentTwilightBell(-0.07)).toBeGreaterThan(0.8);
    expect(computeNoctilucentTwilightBell(0.02)).toBeGreaterThan(0.1);
    expect(computeNoctilucentTwilightBell(NOCTILUCENT_DAYLIGHT_SKIP_SUN_Z + 0.01)).toBe(0);
    expect(computeNoctilucentTwilightBell(NOCTILUCENT_NIGHT_SKIP_SUN_Z - 0.01)).toBe(0);

    // Shadow-square eclipse penumbra bell.
    expect(computeNoctilucentEclipseBell(0.22)).toBeGreaterThan(0.8);
    expect(computeNoctilucentEclipseBell(0.85)).toBe(0);
    expect(computeNoctilucentEclipseBell(0.01)).toBe(0);

    const ring = debugRing();
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: NOCTILUCENT_MIN_AIR_DENSITY },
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

    const uniforms = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
    const scratch = createNoctilucentPackScratch();
    const res = {
      skip: false,
      reason: 'ok' as NoctilucentSkipReason,
      intensity: 0,
      sunZ: 0,
    };
    const baseView = { ts0: 0, s: 0, u: 0, h: 150, yaw: 0, pitch: 0.22, fovRad: 1.2 };
    const twilightSun = [Math.cos(-0.07), 0, Math.sin(-0.07)] as const;

    // 1. Airless skip.
    packNoctilucentUniformsInto(
      uniforms,
      vacuumRing,
      baseView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: twilightSun },
      res,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('vacuum');

    // 2. Bright daylight skip (sunDir.z > 0.09).
    packNoctilucentUniformsInto(
      uniforms,
      ring,
      baseView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: [0.85, 0, 0.52] },
      res,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('daylight');

    // 3. Deep midnight skip (sunDir.z < -0.24).
    packNoctilucentUniformsInto(
      uniforms,
      ring,
      baseView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: [0.85, 0, -0.52] },
      res,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('deep-night');

    // 4. Enclosed Option A cylinder skips, while Option B banded cylinder (bands = 6) packs cleanly!
    packNoctilucentUniformsInto(
      uniforms,
      oneillEnclosed,
      baseView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: twilightSun },
      res,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('cylinder-enclosed');

    packNoctilucentUniformsInto(
      uniforms,
      oneillBanded,
      baseView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: twilightSun },
      res,
    );
    expect(res.skip).toBe(false);
    expect(res.reason).toBe('ok');

    // 5. Active blue-hour pack: verify left-handed camRight = (0, 1, 0) at yaw = 0, HDR cap <= 0.32,
    //    and exact 0-byte reducedMotion freeze across advancing timeS.
    packNoctilucentUniformsInto(
      uniforms,
      ring,
      baseView,
      1920,
      1080,
      15.5,
      true,
      scratch,
      { sunDir: twilightSun },
      res,
    );
    expect(res.skip).toBe(false);
    expect(res.reason).toBe('ok');
    expect(uniforms[4]).toBeCloseTo(0, 6);
    expect(uniforms[5]).toBeCloseTo(1, 6);
    expect(uniforms[6]).toBeCloseTo(0, 6);
    expect(uniforms[11]).toBe(0);
    expect(uniforms[17]).toBeLessThanOrEqual(NOCTILUCENT_MAX_HDR_CAP);
    const snap = new Uint8Array(uniforms.buffer.slice(0));

    packNoctilucentUniformsInto(
      uniforms,
      ring,
      baseView,
      1920,
      1080,
      890.2,
      true,
      scratch,
      { sunDir: twilightSun },
      res,
    );
    expect(new Uint8Array(uniforms.buffer)).toEqual(snap);
  });

  it('fast-skips with 0 GPU work in daylight/midnight/inactive, coalesces into sharedColorPass, and audits WGSL', async () => {
    expect(NOCTILUCENT_SHADER_WGSL).toContain('fn vs(');
    expect(NOCTILUCENT_SHADER_WGSL).toContain('fn fs(');
    expect(NOCTILUCENT_SHADER_WGSL).toContain('nlcWave');
    expect(NOCTILUCENT_SHADER_WGSL).not.toContain('pow(');
    expect(NOCTILUCENT_SHADER_WGSL).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);

    const pass = createNoctilucentPass() as NoctilucentPass;
    pass.encode({} as never);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const ring = debugRing();
    const harness = makeMockGpuHarness();
    await pass.init(harness.fakeDevice, ring);

    // Bright daylight -> 0-draw fast-skip.
    pass.setDebugOverride({ sunDir: [0.5, 0, 0.866] });
    pass.encode(harness.makeCtx());
    expect(pass.lastSkipReason).toBe('daylight');
    expect(pass.lastDrawCalls).toBe(0);
    expect(harness.getCounts()).toEqual({ writeBufferCalls: 0, drawCalls: 0, beginPassCalls: 0 });

    // Deep midnight -> 0-draw fast-skip.
    pass.setDebugOverride({ sunDir: [0.5, 0, -0.866] });
    pass.encode(harness.makeCtx());
    expect(pass.lastSkipReason).toBe('deep-night');
    expect(harness.getCounts()).toEqual({ writeBufferCalls: 0, drawCalls: 0, beginPassCalls: 0 });

    // Blue-hour twilight with sharedColorPass.hasDepth -> coalesces with 0 extra render passes.
    pass.setDebugOverride({ sunDir: [Math.cos(-0.07), 0, Math.sin(-0.07)] });
    pass.encode(harness.makeCtx({ sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(harness.getCounts().drawCalls).toBe(1);
    expect(harness.getCounts().beginPassCalls).toBe(0);

    // Inactive -> 0-draw skip.
    harness.resetCounts();
    pass.setActive(false);
    pass.encode(harness.makeCtx({ sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('inactive');
    expect(harness.getCounts()).toEqual({ writeBufferCalls: 0, drawCalls: 0, beginPassCalls: 0 });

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

  it('supports sync createRenderPipeline fallback, hasReadOnlyDepth coalescing, 5-arg viewports on standalone/shared, and pre-writeBuffer guards', async () => {
    const ring = debugRing();
    const writeBuffer = vi.fn();
    const createRenderPipeline = vi.fn(
      () => ({ label: 'nlc-sync' }) as unknown as GPURenderPipeline,
    );
    const syncDevice = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline,
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = createNoctilucentPass() as NoctilucentPass;
    await pass.init(syncDevice, ring);
    expect(createRenderPipeline).toHaveBeenCalledTimes(1);

    pass.setDebugOverride({ sunDir: [Math.cos(-0.07), 0, Math.sin(-0.07)] });

    // 1. Coalesces on hasReadOnlyDepth=true with partial internalWidth=960, internalHeight=0 -> 960x1080.
    const sharedSetViewport = vi.fn();
    const sharedSetScissorRect = vi.fn();
    const sharedDraw = vi.fn();
    const harness = makeMockGpuHarness();
    const baseCtx = harness.makeCtx();
    pass.encode({
      ...baseCtx,
      width: 1920,
      height: 1080,
      targets: { internalWidth: 960, internalHeight: 0 },
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: sharedSetViewport,
          setScissorRect: sharedSetScissorRect,
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: sharedDraw,
        } as unknown as GPURenderPassEncoder,
      },
    } as unknown as Parameters<NoctilucentPass['encode']>[0]);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastCoalesced).toBe(true);
    expect(sharedSetViewport).toHaveBeenCalledWith(0, 0, 960, 1080, 0, 1);
    expect(sharedSetScissorRect).toHaveBeenCalledWith(0, 0, 960, 1080);
    expect(sharedDraw).toHaveBeenCalledWith(3);

    // 2. Standalone encode ALSO applies 5-arg dynres viewport.
    const stViewport = vi.fn();
    const stScissor = vi.fn();
    const stDraw = vi.fn();
    const stEnd = vi.fn();
    pass.encode({
      ...baseCtx,
      width: 1920,
      height: 1080,
      targets: { internalWidth: 1280, internalHeight: 720 },
      encoder: {
        beginRenderPass: vi.fn(() => ({
          setViewport: stViewport,
          setScissorRect: stScissor,
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: stDraw,
          end: stEnd,
        })),
      } as unknown as GPUCommandEncoder,
    } as unknown as Parameters<NoctilucentPass['encode']>[0]);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(stViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(stScissor).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(stDraw).toHaveBeenCalledWith(3);
    expect(stEnd).toHaveBeenCalledTimes(1);

    // 3. Missing beginRenderPass without valid sharedColorPass aborts BEFORE writeBuffer.
    writeBuffer.mockClear();
    pass.encode({
      ...baseCtx,
      encoder: {} as GPUCommandEncoder,
      sharedColorPass: { hasDepth: false, encoder: undefined as unknown as GPURenderPassEncoder },
    } as unknown as Parameters<NoctilucentPass['encode']>[0]);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
  });

  it('composes shader-f16 and f32 WGSL with hue-preserving HDR cap and strictly ordered smoothstep bounds, handles Option A/B (bands 1/6/3), applies standalone 5-arg viewport, and tracks usingF16', async () => {
    const f32Wgsl = buildNoctilucentShaderWgsl(false);
    const f16Wgsl = buildNoctilucentShaderWgsl(true);
    expect(f32Wgsl).toBe(NOCTILUCENT_SHADER_WGSL);
    expect(f16Wgsl).toBe(NOCTILUCENT_SHADER_F16_WGSL);
    expect(f32Wgsl).toContain('alias nlcf16 = f32;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias nlcf16 = f16;');
    expect(f16Wgsl).toContain('alias nlcvec3 = vec3<f16>;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(src).not.toMatch(/\bmeta\s*:/);
      expect(src).toContain('nlcClampHdr(');
      const smoothsteps = [
        ...src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g),
      ];
      expect(smoothsteps.length).toBeGreaterThanOrEqual(5);
      for (const m of smoothsteps) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    // O'Neill Option A (bands: 1) skips with cylinder-enclosed, while Option B (even 6 & odd 3) packs cleanly.
    const ring = debugRing();
    const uniforms = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
    const scratch = createNoctilucentPackScratch();
    const res = { skip: false, reason: 'ok' as NoctilucentSkipReason, intensity: 0, sunZ: 0 };
    const baseView = { ts0: 0, s: 0, u: 0, h: 150, yaw: 0, pitch: 0.22, fovRad: 1.2 };
    const twilightSun = [Math.cos(-0.07), 0, Math.sin(-0.07)] as const;

    packNoctilucentUniformsInto(
      uniforms,
      { ...ring, ends: 'caps', bands: 1 },
      baseView,
      1920,
      1080,
      10,
      false,
      scratch,
      { sunDir: twilightSun },
      res,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('cylinder-enclosed');

    for (const bands of [6, 3]) {
      packNoctilucentUniformsInto(
        uniforms,
        { ...ring, ends: 'caps', bands },
        baseView,
        1920,
        1080,
        10,
        false,
        scratch,
        { sunDir: twilightSun },
        res,
      );
      expect(res.skip).toBe(false);
      expect(res.reason).toBe('ok');
    }

    // Hardware shader-f16 selection, f32 fallback, destroy() reset, and standalone 5-arg dynamic viewport.
    const codes: string[] = [];
    const viewports: number[][] = [];
    const scissors: number[][] = [];
    const makeDevice = (hasF16: boolean) =>
      ({
        features: new Set(hasF16 ? ['shader-f16'] : []),
        createShaderModule: (d: { code: string }) => {
          codes.push(d.code);
          return {};
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {} },
      }) as unknown as GPUDevice;

    const pass = createNoctilucentPass() as NoctilucentPass;
    await pass.init(makeDevice(true), ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(codes[0]).toContain('enable f16;');

    pass.setDebugOverride({ sunDir: twilightSun });
    pass.encode({
      view: baseView,
      timeS: 10,
      width: 1920,
      height: 1080,
      targets: { internalWidth: 960, internalHeight: 540 },
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: {
        beginRenderPass: () => ({
          setViewport: (...args: number[]) => viewports.push(args),
          setScissorRect: (...args: number[]) => scissors.push(args),
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {},
        }),
      },
    } as never);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(viewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 960, 540]]);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    await pass.init(makeDevice(false), ring);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(codes[1]).toContain('alias nlcf16 = f32;');
    expect(codes[1]).not.toContain('enable f16;');
    pass.destroy();
  });

  it('hardens extreme ts0=1e305 wrap, negative timeS, numeric seed, Metal-3 ordered f32 HDR cap, shader-f16->f32 fallback, sharedColorPass without standalone views, and 0-byte upload dedup', async () => {
    const ring = { ...debugRing(), seed: 424242 as unknown as bigint } as RingSpec;
    const wrapped = wrapNoctilucentAbsS({ ts0: 1e305, s: 12.5 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapNoctilucentAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

    // Negative timeS wraps cleanly into [0, 3600) and ts0=1e305 packs finite uniforms.
    const uniforms = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
    const scratch = createNoctilucentPackScratch();
    const res = {
      skip: true,
      reason: 'uninitialized' as NoctilucentSkipReason,
      intensity: 0,
      sunZ: 0,
    };
    const twilightSun = [Math.cos(-0.07), 0, Math.sin(-0.07)] as const;
    packNoctilucentUniformsInto(
      uniforms,
      ring,
      { ts0: 1e305, s: 12.5, u: 0, h: 150, yaw: 0, pitch: 0.22, fovRad: 1.2 },
      1920,
      1080,
      -45.5,
      false,
      scratch,
      { sunDir: twilightSun },
      res,
    );
    expect(res.skip).toBe(false);
    expect(uniforms[11]).toBeGreaterThanOrEqual(0);
    expect(uniforms[11]).toBeLessThan(3600);
    for (let i = 0; i < uniforms.length; i++) {
      expect(Number.isFinite(uniforms[i])).toBe(true);
    }

    // WGSL uses Metal-3 ordered finite helpers & f32 hue-preserving nlcClampHdr.
    for (const src of [NOCTILUCENT_SHADER_WGSL, NOCTILUCENT_SHADER_F16_WGSL]) {
      expect(src).toContain('fn nlcIsFinite(');
      expect(src).toContain('fn nlcClampHdr(rgb: vec3<f32>');
      expect(src).not.toContain('discard;');
    }

    // shader-f16 compile failure cleanly falls back to f32.
    const codes: string[] = [];
    const writeBuffer = vi.fn();
    let f16Failed = false;
    const fallbackDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: (d: { code: string }) => {
        codes.push(d.code);
        return { isF16: d.code.includes('enable f16;') };
      },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: { vertex?: { module?: { isF16?: boolean } } }) => {
        if (desc.vertex?.module?.isF16 && !f16Failed) {
          f16Failed = true;
          throw new Error('f16 pipeline compile failed');
        }
        return { label: 'nlc-f32' };
      },
      createBuffer: () => ({ destroy: vi.fn() }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = createNoctilucentPass() as NoctilucentPass;
    pass.setReducedMotion(true);
    await pass.init(fallbackDevice, ring);
    expect(pass.usedF16).toBe(false);
    expect(pass.usingF16).toBe(false);
    expect(codes.length).toBe(2);
    expect(codes[0]).toContain('enable f16;');
    expect(codes[1]).not.toContain('enable f16;');

    // Coalesces into read-only-depth sharedColorPass without standalone colorView/depthView/encoder,
    // and deduplicates bit-exact steady-state reducedMotion frames to 0 uploaded bytes.
    pass.setDebugOverride({ sunDir: twilightSun });
    const sharedDraw = vi.fn();
    const roCtx = {
      view: { ts0: 1e305, s: 12.5, u: 0, h: 150, yaw: 0, pitch: 0.22, fovRad: 1.2 },
      timeS: 10,
      width: 1920,
      height: 1080,
      sharedColorPass: {
        hasDepth: false,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: sharedDraw,
        },
      },
    } as unknown as Parameters<NoctilucentPass['encode']>[0];

    pass.encode(roCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(NOCTILUCENT_UNIFORM_BYTES);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    pass.encode({ ...roCtx, timeS: 75 } as unknown as Parameters<NoctilucentPass['encode']>[0]);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(sharedDraw).toHaveBeenCalledTimes(2);
    pass.destroy();
  });
});
