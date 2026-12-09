import { PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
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
  NOCTILUCENT_UNIFORM_FLOATS,
  type NoctilucentSkipReason,
  packNoctilucentUniformsInto,
} from './model.ts';
import createNoctilucentPass, {
  buildNoctilucentShaderWgsl,
  flag,
  NOCTILUCENT_PASS_ORDER,
  NOCTILUCENT_SHADER_WGSL,
  NOCTILUCENT_VERTEX_COUNT,
  type NoctilucentPass,
} from './pass.ts';

function makeMockGpuHarness(options: { withF16?: boolean } = {}) {
  let writeBufferCalls = 0;
  let drawCalls = 0;
  let lastDrawVerts = 0;
  let beginPassCalls = 0;
  let lastPipeline: unknown = null;
  let compiledCode = '';
  const createdPipelines: Array<{ label?: string; constants?: Record<string, number> }> = [];
  const fakeDevice = {
    features: new Set<string>(options.withF16 ? ['shader-f16'] : []),
    createShaderModule: (desc: { code?: string }) => {
      compiledCode = desc?.code ?? '';
      return {};
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async (desc: {
      label?: string;
      fragment?: { constants?: Record<string, number> };
    }) => {
      const p = { label: desc?.label, constants: desc?.fragment?.constants };
      createdPipelines.push(p);
      return p;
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
            setViewport: () => {},
            setScissorRect: () => {},
            setPipeline: (p: unknown) => {
              lastPipeline = p;
            },
            setBindGroup: () => {},
            draw: (v: number) => {
              drawCalls++;
              lastDrawVerts = v;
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
              setPipeline: (p: unknown) => {
                lastPipeline = p;
              },
              setBindGroup: () => {},
              draw: (v: number) => {
                drawCalls++;
                lastDrawVerts = v;
              },
            },
          }
        : undefined,
    }) as unknown as Parameters<NoctilucentPass['encode']>[0];

  return {
    fakeDevice,
    makeCtx,
    getCounts: () => ({ writeBufferCalls, drawCalls, beginPassCalls, lastDrawVerts }),
    getCompiledCode: () => compiledCode,
    getCreatedPipelines: () => createdPipelines,
    getLastPipeline: () => lastPipeline,
    resetCounts: () => {
      writeBufferCalls = 0;
      drawCalls = 0;
      lastDrawVerts = 0;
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

  it('fast-skips with 0 GPU work in daylight/midnight/inactive, selects NLC_ECLIPSE_MODE, gates shader-f16, and audits WGSL', async () => {
    expect(NOCTILUCENT_SHADER_WGSL).toContain('fn vs(');
    expect(NOCTILUCENT_SHADER_WGSL).toContain('fn fs(');
    expect(NOCTILUCENT_SHADER_WGSL).toContain('computeBandYBounds');
    expect(NOCTILUCENT_SHADER_WGSL).toContain('nlcSinT3H');
    expect(NOCTILUCENT_SHADER_WGSL).not.toContain('enable f16');
    expect(NOCTILUCENT_SHADER_WGSL).not.toContain('pow(');
    expect(NOCTILUCENT_SHADER_WGSL).not.toMatch(/\b(dpdx|dpdy|fwidth|discard)\b/);

    const f16Wgsl = buildNoctilucentShaderWgsl(true);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias nhf = f16;');
    expect(f16Wgsl).toContain('alias nhvec3 = vec3<f16>;');
    expect(f16Wgsl).not.toContain('enable f16;\nenable f16;');

    const pass = createNoctilucentPass() as NoctilucentPass;
    pass.encode({} as never);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const ring = debugRing();
    const harness = makeMockGpuHarness({ withF16: false });
    await pass.init(harness.fakeDevice, ring);
    expect(pass.usesF16).toBe(false);
    expect(harness.getCompiledCode()).not.toContain('enable f16;');
    expect(harness.getCreatedPipelines().map((p) => p.constants?.NLC_ECLIPSE_MODE)).toEqual([0, 1]);

    // Bright daylight -> 0-draw fast-skip.
    pass.setDebugOverride({ sunDir: [0.5, 0, 0.866] });
    pass.encode(harness.makeCtx());
    expect(pass.lastSkipReason).toBe('daylight');
    expect(pass.lastDrawCalls).toBe(0);
    expect(harness.getCounts()).toEqual({
      writeBufferCalls: 0,
      drawCalls: 0,
      beginPassCalls: 0,
      lastDrawVerts: 0,
    });

    // Deep midnight -> 0-draw fast-skip.
    pass.setDebugOverride({ sunDir: [0.5, 0, -0.866] });
    pass.encode(harness.makeCtx());
    expect(pass.lastSkipReason).toBe('deep-night');
    expect(harness.getCounts()).toEqual({
      writeBufferCalls: 0,
      drawCalls: 0,
      beginPassCalls: 0,
      lastDrawVerts: 0,
    });

    // Blue-hour twilight with sharedColorPass.hasDepth -> coalesces with 0 extra render passes.
    pass.setDebugOverride({ sunDir: [Math.cos(-0.07), 0, Math.sin(-0.07)] });
    pass.encode(harness.makeCtx({ sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(harness.getCounts().drawCalls).toBe(1);
    expect(harness.getCounts().lastDrawVerts).toBe(NOCTILUCENT_VERTEX_COUNT);
    expect(harness.getCounts().beginPassCalls).toBe(0);
    expect(
      (harness.getLastPipeline() as { constants?: Record<string, number> })?.constants
        ?.NLC_ECLIPSE_MODE,
    ).toBe(0);

    // Shadow-square ring selects NLC_ECLIPSE_MODE = 1 pipeline when override.sunDir is absent.
    const squaresRing: RingSpec = {
      ...ring,
      light: {
        kind: 'squares',
        plates: {
          count: 20,
          plateRadiusM: ring.radiusM * 0.28,
          angularLength: Math.PI / 20,
          periodS: 86_400,
          phase: 0,
        },
      },
    };
    const sqPass = createNoctilucentPass() as NoctilucentPass;
    const f16Harness = makeMockGpuHarness({ withF16: true });
    await sqPass.init(f16Harness.fakeDevice, squaresRing);
    expect(sqPass.usesF16).toBe(true);
    expect(f16Harness.getCompiledCode()).toContain('enable f16;');
    const packScratch = createNoctilucentPackScratch();
    const u = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
    const sqCheck = packNoctilucentUniformsInto(
      u,
      squaresRing,
      { ts0: 0, s: 0, u: 0, h: 180, yaw: 0, pitch: 0.2, fovRad: 1.2 },
      1920,
      1080,
      0,
      false,
      packScratch,
      { sunVisible: 0.22 },
    );
    expect(sqCheck).toBe(packScratch.result);
    expect(sqCheck.eclipseMode).toBe(true);
    sqPass.setDebugOverride({ sunVisible: 0.22 });
    sqPass.encode(f16Harness.makeCtx({ sharedHasDepth: true }));
    expect(sqPass.lastSkipReason).toBe('ok');
    expect(
      (f16Harness.getLastPipeline() as { constants?: Record<string, number> })?.constants
        ?.NLC_ECLIPSE_MODE,
    ).toBe(1);
    sqPass.destroy();

    // Inactive -> 0-draw skip.
    harness.resetCounts();
    pass.setActive(false);
    pass.encode(harness.makeCtx({ sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('inactive');
    expect(harness.getCounts()).toEqual({
      writeBufferCalls: 0,
      drawCalls: 0,
      beginPassCalls: 0,
      lastDrawVerts: 0,
    });

    // Zero-alloc pack CPU budget check (Rule 9 10x margin).
    const cpuPackBudget = await measureBudget(
      () => {
        packNoctilucentUniformsInto(
          u,
          ring,
          { ts0: 0, s: 0, u: 0, h: 180, yaw: 0, pitch: 0.2, fovRad: 1.2 },
          1920,
          1080,
          12.5,
          false,
          packScratch,
          null,
        );
      },
      { rounds: 6, warmups: 2, pauseMs: 1 },
    );
    console.info(`[noctilucent pack node] normalised=${cpuPackBudget.normalisedMs.toFixed(4)} ms`);
    // Real budget < 0.05 ms/call; Rule-9 10x cap = 0.5 ms
    expect(cpuPackBudget.normalisedMs).toBeLessThan(0.5);

    // Lifecycle & mid-init destroy cancellation.
    pass.destroy();
    pass.destroy();

    const pendingResolves: Array<() => void> = [];
    const slowDevice = {
      features: new Set<string>(),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          pendingResolves.push(() => resolve({}));
        }),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
    } as unknown as GPUDevice;

    const initPromise = pass.init(slowDevice, ring);
    pass.destroy();
    while (pendingResolves.length > 0) pendingResolves.pop()?.();
    await initPromise;
    pass.encode(harness.makeCtx());
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
  });
});
