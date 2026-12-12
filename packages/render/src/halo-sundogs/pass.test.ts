import { emptyViewState, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  HALO_22_DEG_RAD,
  HALO_SUNDOGS_FLAG,
  HALO_SUNDOGS_MAX_HDR,
  HALO_SUNDOGS_PASS_ORDER,
  HALO_SUNDOGS_UNIFORM_BYTES,
  HALO_SUNDOGS_UNIFORM_FLOATS,
  HALO_SUNDOGS_VERTEX_COUNT,
  haloSundogsOneillBandPairCount,
  haloSundogsSkipReason,
  packHaloSundogsInto,
  wrapHaloSundogsAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  buildHaloSundogsShaderWgsl,
  createHaloSundogsPass,
  flag,
  HALO_SUNDOGS_SHADER_F16_WGSL,
  HALO_SUNDOGS_SHADER_WGSL,
} from './pass.ts';

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ...emptyViewState(),
    h: 450,
    yaw: 0,
    pitch: 0.22,
    fovRad: 1.15,
    timeS: 25,
    ...overrides,
  };
}

function makeMockDevice(useF16 = true) {
  const destroyed: string[] = [];
  const buffers: Array<{ label: string; destroy: ReturnType<typeof vi.fn> }> = [];
  const writeBuffer = vi.fn();
  const createRenderPipelineAsync = vi.fn(async (desc: GPURenderPipelineDescriptor) => ({
    label: desc.label ?? 'pipe',
  }));
  const device = {
    features: {
      has: (feat: string) => feat === 'shader-f16' && useF16,
    },
    createBindGroupLayout: vi.fn((desc: GPUBindGroupLayoutDescriptor) => ({ label: desc.label })),
    createPipelineLayout: vi.fn((desc: GPUPipelineLayoutDescriptor) => ({ label: desc.label })),
    createShaderModule: vi.fn((desc: GPUShaderModuleDescriptor) => ({
      label: desc.label,
      code: desc.code,
    })),
    createRenderPipelineAsync,
    createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => ({
      label: desc.label ?? 'pipe',
    })),
    createBuffer: vi.fn((desc: GPUBufferDescriptor) => {
      const b = {
        label: desc.label ?? 'buf',
        destroy: vi.fn(() => {
          destroyed.push(desc.label ?? 'buf');
        }),
      };
      buffers.push(b);
      return b;
    }),
    createBindGroup: vi.fn((desc: GPUBindGroupDescriptor) => ({ label: desc.label })),
    queue: { writeBuffer },
  } as unknown as GPUDevice;
  return { device, destroyed, buffers, writeBuffer, createRenderPipelineAsync };
}

function makeMockPassEncoder() {
  return {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
    end: vi.fn(),
  };
}

describe('HaloSundogsPass (?flags=halo-sundogs, order 360)', () => {
  it('is auto-discovered behind ?flags=halo-sundogs at unused order PASS_ORDER.clouds + 50 (360)', () => {
    expect(flag).toBe(HALO_SUNDOGS_FLAG);
    expect(HALO_SUNDOGS_PASS_ORDER).toBe(PASS_ORDER.clouds + 50);
    expect(HALO_SUNDOGS_PASS_ORDER).toBe(360);

    const all = [{ id: 'halo-sundogs', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'halo-sundogs')).toBe(false);
    const active = enabledPasses(all, new Set([HALO_SUNDOGS_FLAG]));
    expect(active.some((p) => p.id === 'halo-sundogs')).toBe(true);

    const pass = createHaloSundogsPass();
    expect(pass.name).toBe('halo-sundogs');
    expect(pass.order).toBe(360);
  });

  it('enforces all fast-skip gates including O’Neill Option A cylinder-enclosed vs Option B open glass strips', () => {
    const ring = debugRing();
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0 },
    };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };
    const optionARing: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 1,
    };
    const optionBRing: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
    };

    expect(haloSundogsSkipReason(ring, 0.25, 1, 0, false)).toBe('inactive');
    expect(haloSundogsSkipReason(null, 0.25, 1, 0, true)).toBe('inactive');
    expect(haloSundogsSkipReason(vacuumRing, 0.25, 1, 0, true)).toBe('vacuum');
    expect(haloSundogsSkipReason(wreckedRing, 0.25, 1, 0, true)).toBe('wrecked');
    expect(haloSundogsSkipReason(optionARing, 0.25, 1, 0, true)).toBe('cylinder-enclosed');
    expect(haloSundogsSkipReason(optionBRing, 0.25, 1, 0, true)).toBe('ok');
    expect(haloSundogsSkipReason(ring, 0.25, 1, 0.85, true)).toBe('overcast');
    expect(haloSundogsSkipReason(ring, 0.005, 1, 0, true)).toBe('night');
    expect(haloSundogsSkipReason(ring, 0.25, 0.05, 0, true)).toBe('night');
    expect(haloSundogsSkipReason(ring, 0.25, 1, 0.1, true)).toBe('ok');
  });

  it('packs exact left-handed Arcward camera basis matching frame/camera.ts, widening parhelia with elevation, and freezing under reducedMotion', () => {
    const ring = debugRing();
    const out = new Float32Array(HALO_SUNDOGS_UNIFORM_FLOATS);

    // Uninitialized buffer & zero viewport guards.
    expect(
      packHaloSundogsInto(
        {
          ring,
          view: baseView(),
          width: 1280,
          height: 720,
          sunDir: [0.95, 0, 0.3],
          sunVisible: 1,
          overcast: 0,
          timeS: 10,
          active: true,
          reducedMotion: false,
        },
        new Float32Array(8),
      ).skipReason,
    ).toBe('uninitialized');
    expect(
      packHaloSundogsInto(
        {
          ring,
          view: baseView(),
          width: 0,
          height: 720,
          sunDir: [0.95, 0, 0.3],
          sunVisible: 1,
          overcast: 0,
          timeS: 10,
          active: true,
          reducedMotion: false,
        },
        out,
      ).skipReason,
    ).toBe('zero-viewport');

    // Away-from-sun frustum cull (camera facing -X while sun is +X).
    expect(
      packHaloSundogsInto(
        {
          ring,
          view: baseView({ yaw: Math.PI, pitch: 0 }),
          width: 1280,
          height: 720,
          sunDir: [0.95, 0, 0.3],
          sunVisible: 1,
          overcast: 0,
          timeS: 10,
          active: true,
          reducedMotion: false,
        },
        out,
      ).skipReason,
    ).toBe('away-from-sun');

    // Exact left-handed Arcward basis at yaw = 0, pitch = 0, fov = 90 deg, aspect = 16/9.
    const resLevel = packHaloSundogsInto(
      {
        ring,
        view: baseView({ yaw: 0, pitch: 0, fovRad: Math.PI / 2, h: 40 }),
        width: 1600,
        height: 900,
        sunDir: [Math.cos(0.22), 0, Math.sin(0.22)],
        sunVisible: 1,
        overcast: 0,
        timeS: 42.5,
        active: true,
        reducedMotion: false,
      },
      out,
    );
    expect(resLevel.skipReason).toBe('ok');
    expect(out[0]).toBeCloseTo(1, 5); // camFwd.x
    expect(out[1]).toBeCloseTo(0, 5);
    expect(out[2]).toBeCloseTo(0, 5);
    expect(out[3]).toBeCloseTo(1, 5); // 1 / tan(pi/4)
    expect(out[4]).toBeCloseTo(0, 5); // unit camRight.x
    expect(out[5]).toBeCloseTo(1, 5); // unit camRight.y (+u to the right!)
    expect(out[6]).toBeCloseTo(0, 5);
    expect(out[7]).toBeCloseTo(900 / 1600, 5); // 1 / (tanHalfFov * aspect)
    expect(out[8]).toBeCloseTo(0, 5); // unit camUp.x
    expect(out[9]).toBeCloseTo(0, 5);
    expect(out[10]).toBeCloseTo(1, 5); // unit camUp.z (+Z strictly up!)
    expect(out[11]).toBeCloseTo(1600 / 900, 5); // aspect
    expect(out[17]).toBeCloseTo(42.5, 4); // live animTimeS
    expect(out[18]).toBeCloseTo(HALO_SUNDOGS_MAX_HDR, 5);
    const lowSunParheliaAz = out[19] ?? 0;
    const lowSunParheliaGain = out[23] ?? 0;
    const lowAltStrength = resLevel.strength;

    // Pitch +45 deg, high altitude, higher solar elevation, reducedMotion = true.
    const outHigh = new Float32Array(HALO_SUNDOGS_UNIFORM_FLOATS);
    const resHigh = packHaloSundogsInto(
      {
        ring,
        view: baseView({ yaw: 0, pitch: Math.PI / 4, fovRad: Math.PI / 2, h: 950 }),
        width: 1600,
        height: 900,
        sunDir: [Math.cos(0.75), 0, Math.sin(0.75)],
        sunVisible: 1,
        overcast: 0,
        timeS: 123.4,
        active: true,
        reducedMotion: true,
      },
      outHigh,
    );
    expect(resHigh.skipReason).toBe('ok');
    expect(outHigh[8]).toBeCloseTo(-Math.SQRT1_2, 5); // camUp = (-sp*cy, -sp*sy, cp)
    expect(outHigh[10]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(outHigh[17]).toBe(0); // reducedMotion freezes animTimeS strictly to 0
    expect(outHigh[19]).toBeGreaterThan(lowSunParheliaAz); // higher sun widens parhelia beyond 22 deg
    expect(outHigh[19]).toBeGreaterThan(HALO_22_DEG_RAD);
    expect(outHigh[23]).toBeLessThan(lowSunParheliaGain); // parhelia fade gently at higher elevation
    expect(resHigh.strength).toBeGreaterThan(lowAltStrength); // high altitude boosts cirrus halo
  });

  it('composes shader-f16 and f32 WGSL cleanly with zero pow(), zero derivatives, and solar-cone early-out before depthTex', () => {
    const f32Wgsl = buildHaloSundogsShaderWgsl(false);
    const f16Wgsl = buildHaloSundogsShaderWgsl(true);

    expect(HALO_SUNDOGS_SHADER_WGSL).toBe(f32Wgsl);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias hsf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias hsf16 = f16;');
    expect(f16Wgsl).toContain('alias hsvec3 = vec3<f16>;');

    // Zero power calls and zero fragment derivatives.
    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);

    // Solar-cone early-out must run strictly before reading depthTex.
    const coneIdx = f32Wgsl.indexOf('cosTheta < 0.78');
    const depthIdx = f32Wgsl.indexOf('textureLoad(depthTex');
    expect(coneIdx).toBeGreaterThan(0);
    expect(depthIdx).toBeGreaterThan(coneIdx);
    expect(f32Wgsl).toContain('sceneDepth > 1e-6');
  });

  it('coalesces into depthless & read-only-depth sharedColorPass with HiFi-TAA internal viewport, falls back on writable depth, and handles mid-init destroy()', async () => {
    const ring = debugRing();
    const { device, destroyed } = makeMockDevice(true);
    const pass = createHaloSundogsPass();
    pass.setDebugOverride({ sunDir: [0.96, 0, 0.28], sunVisible: 1, overcast: 0 });
    await pass.init(device, ring);
    await pass.warmupGpu();
    expect(pass.stats.usedF16).toBe(true);

    const depthView = { label: 'depth' } as unknown as GPUTextureView;
    const colorView = { label: 'color' } as unknown as GPUTextureView;

    // 1. Depthless sharedColorPass with HiFi-TAA dynres internal 640x360 vs output 1280x720.
    const sharedEnc1 = makeMockPassEncoder();
    const cmdEnc1 = { beginRenderPass: vi.fn() };
    const ctx1 = {
      encoder: cmdEnc1 as unknown as GPUCommandEncoder,
      colorView,
      depthView,
      width: 1280,
      height: 720,
      timeS: 12,
      ring,
      view: baseView(),
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: {
        encoder: sharedEnc1 as unknown as GPURenderPassEncoder,
        hasDepth: false,
        hasReadOnlyDepth: false,
      },
    } as unknown as HifiFrameContext;

    pass.encode(ctx1);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(cmdEnc1.beginRenderPass).not.toHaveBeenCalled();
    expect(sharedEnc1.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(sharedEnc1.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(sharedEnc1.draw).toHaveBeenCalledWith(HALO_SUNDOGS_VERTEX_COUNT, 1, 0, 0);

    // 2. Read-only-depth sharedColorPass also coalesces cleanly (safe to sample depthTex).
    const sharedEnc2 = makeMockPassEncoder();
    const ctx2 = {
      ...ctx1,
      sharedColorPass: {
        encoder: sharedEnc2 as unknown as GPURenderPassEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    } as unknown as HifiFrameContext;
    pass.encode(ctx2);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(sharedEnc2.draw).toHaveBeenCalledWith(HALO_SUNDOGS_VERTEX_COUNT, 1, 0, 0);

    // 3. Writable-depth sharedColorPass must NOT coalesce (would conflict with depthTex read).
    const fallbackEnc = makeMockPassEncoder();
    const cmdEnc3 = { beginRenderPass: vi.fn(() => fallbackEnc) };
    const ctx3 = {
      ...ctx1,
      encoder: cmdEnc3 as unknown as GPUCommandEncoder,
      sharedColorPass: {
        encoder: makeMockPassEncoder() as unknown as GPURenderPassEncoder,
        hasDepth: true,
        hasReadOnlyDepth: false,
      },
    } as unknown as HifiFrameContext;
    pass.encode(ctx3);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(cmdEnc3.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(fallbackEnc.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(fallbackEnc.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(fallbackEnc.draw).toHaveBeenCalledWith(HALO_SUNDOGS_VERTEX_COUNT, 1, 0, 0);
    expect(fallbackEnc.end).toHaveBeenCalledTimes(1);

    // 3b. packHaloSundogsInto reuses pre-allocated resultOut without heap allocations.
    const reusableOut = new Float32Array(HALO_SUNDOGS_UNIFORM_FLOATS);
    const reusableResult = { skipReason: 'uninitialized' as const, strength: 0 };
    const rOk = packHaloSundogsInto(
      {
        ring,
        view: baseView(),
        width: 1280,
        height: 720,
        sunDir: [0.95, 0, 0.31],
        sunVisible: 1,
        overcast: 0,
        timeS: 10,
        active: true,
        reducedMotion: false,
      },
      reusableOut,
      reusableResult,
    );
    expect(rOk).toBe(reusableResult);
    expect(reusableResult.skipReason).toBe('ok');
    expect(reusableResult.strength).toBeGreaterThan(0);

    const rSkip = packHaloSundogsInto(
      {
        ring,
        view: baseView(),
        width: 0,
        height: 720,
        sunDir: [0.95, 0, 0.31],
        sunVisible: 1,
        overcast: 0,
        timeS: 10,
        active: true,
        reducedMotion: false,
      },
      reusableOut,
      reusableResult,
    );
    expect(rSkip).toBe(reusableResult);
    expect(reusableResult.skipReason).toBe('zero-viewport');
    expect(reusableResult.strength).toBe(0);

    pass.destroy();
    expect(destroyed).toContain('halo-sundogs.uniforms');
    expect(pass.stats.lastSkipReason).toBe('uninitialized');

    // 4. Mid-warmup destroy() aborts cleanly without leaving resources behind.
    const resolvePipes: Array<(v: { label: string }) => void> = [];
    const slowDevice = makeMockDevice(false);
    slowDevice.createRenderPipelineAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePipes.push(resolve);
        }),
    );
    const pass2 = createHaloSundogsPass();
    await pass2.init(slowDevice.device, ring);
    const warmupPromise = pass2.warmupGpu();
    pass2.destroy();
    while (resolvePipes.length > 0) resolvePipes.shift()?.({ label: 'stale' });
    await warmupPromise;
    expect(pass2.stats.lastSkipReason).toBe('uninitialized');
    expect(slowDevice.buffers.length).toBe(0);
  });

  it('enforces zero-discard hue-preserving WGSL, Option B defaulted-bands parity, overflow-safe wrap, f16->f32 fallback & 0-byte uniform dedup', async () => {
    for (const src of [HALO_SUNDOGS_SHADER_WGSL, HALO_SUNDOGS_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bdiscard\b/i);
      expect(src).toContain('clampHaloSundogsHdr');
      expect(src).toContain('inverseSqrt(rayLenSq)');
      expect(src).not.toContain('normalize(in.rayDir)');
    }

    const ring = debugRing();
    expect(haloSundogsOneillBandPairCount(ring)).toBe(0);
    expect(haloSundogsOneillBandPairCount({ ...ring, ends: 'caps', bands: 1 })).toBe(0);
    expect(haloSundogsOneillBandPairCount({ ...ring, ends: 'caps', bands: 6 })).toBe(3);
    expect(haloSundogsOneillBandPairCount({ ...ring, ends: 'caps', bands: 30 })).toBe(12);
    expect(
      haloSundogsOneillBandPairCount({
        ...ring,
        ends: 'caps',
        bands: undefined,
        generator: ' ONeill-Banded-V1 ',
      }),
    ).toBe(3);
    expect(
      haloSundogsSkipReason(
        { ...ring, ends: 'caps', bands: undefined, generator: 'oneill-banded-v1' },
        0.25,
        1,
        0,
        true,
      ),
    ).toBe('ok');

    const wrapped = wrapHaloSundogsAbsS({ ts0: 1e305, s: 42 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);

    const out = new Float32Array(HALO_SUNDOGS_UNIFORM_FLOATS);
    const negRes = packHaloSundogsInto(
      {
        ring,
        view: baseView({ yaw: 0, pitch: 0.2 }),
        width: 1280,
        height: 720,
        sunDir: [0.95, 0, 0.3],
        sunVisible: 1,
        overcast: 0,
        timeS: -10,
        active: true,
        reducedMotion: false,
      },
      out,
    );
    expect(negRes.skipReason).toBe('ok');
    expect(out[17]).toBeCloseTo(3590, 4);

    // f16 -> f32 compile fallback + coalesced draw without standalone colorView/encoder + 0-byte uniform dedup.
    const dev = makeMockDevice(true);
    let failFirst = true;
    dev.createRenderPipelineAsync.mockImplementation(async (desc: GPURenderPipelineDescriptor) => {
      if (failFirst) {
        failFirst = false;
        throw new Error('f16 compile failure');
      }
      return { label: desc.label ?? 'pipe' };
    });
    const pass = createHaloSundogsPass({ reducedMotion: true });
    pass.setDebugOverride({ sunDir: [0.96, 0, 0.28], sunVisible: 1, overcast: 0 });
    await pass.init(dev.device, ring);
    expect(pass.stats.usedF16).toBe(false);

    const sharedEnc = makeMockPassEncoder();
    const coalescedOnlyCtx = {
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      width: 1280,
      height: 720,
      timeS: 10,
      ring,
      view: baseView({ timeS: 10 }),
      sharedColorPass: {
        encoder: sharedEnc as unknown as GPURenderPassEncoder,
        hasDepth: false,
        hasReadOnlyDepth: false,
      },
    } as unknown as HifiFrameContext;

    pass.encode(coalescedOnlyCtx);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBe(HALO_SUNDOGS_UNIFORM_BYTES);
    expect(dev.writeBuffer).toHaveBeenCalledTimes(1);

    pass.encode({ ...coalescedOnlyCtx, timeS: 99, view: baseView({ timeS: 99 }) } as never);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(dev.writeBuffer).toHaveBeenCalledTimes(1);
    pass.destroy();
  });
});
