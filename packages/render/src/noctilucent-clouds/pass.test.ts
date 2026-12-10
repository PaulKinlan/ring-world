import { emptyViewState, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  NOCTILUCENT_CLOUDS_FLAG,
  NOCTILUCENT_CLOUDS_PASS_ORDER,
  NOCTILUCENT_MAX_HDR,
  NOCTILUCENT_UNIFORM_FLOATS,
  NOCTILUCENT_VERTEX_COUNT,
  noctilucentSeedPhase,
  noctilucentSkipReason,
  packNoctilucentCloudsInto,
} from './model.ts';
import {
  buildNoctilucentCloudsShaderWgsl,
  createNoctilucentCloudsPass,
  flag,
  NOCTILUCENT_CLOUDS_SHADER_WGSL,
} from './pass.ts';

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ...emptyViewState(),
    h: 350,
    yaw: 0,
    pitch: 0.14,
    fovRad: 1.15,
    timeS: 20,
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

describe('NoctilucentCloudsPass (?flags=noctilucent-clouds, order 366)', () => {
  it('is auto-discovered behind ?flags=noctilucent-clouds at unused order PASS_ORDER.clouds + 56 (366)', () => {
    expect(flag).toBe(NOCTILUCENT_CLOUDS_FLAG);
    expect(NOCTILUCENT_CLOUDS_PASS_ORDER).toBe(PASS_ORDER.clouds + 56);
    expect(NOCTILUCENT_CLOUDS_PASS_ORDER).toBe(366);

    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'noctilucent-clouds')).toBe(false);
    expect(
      enabledPasses(all, new Set([NOCTILUCENT_CLOUDS_FLAG])).some(
        (p) => p.id === 'noctilucent-clouds',
      ),
    ).toBe(true);

    const pass = createNoctilucentCloudsPass();
    expect(pass.name).toBe('noctilucent-clouds');
    expect(pass.order).toBe(366);
  });

  it('enforces all fast-skip gates strictly outside sunElevRad in [-0.28, -0.08] and on closed cylinders, airless, wrecked, and away views', () => {
    const ring = debugRing();
    const vacuumRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };
    const cylinderA: RingSpec = { ...ring, ends: 'caps', bands: 1 };
    const cylinderB: RingSpec = { ...ring, ends: 'caps', bands: 6 };

    expect(noctilucentSkipReason(ring, -0.17, false)).toBe('inactive');
    expect(noctilucentSkipReason(null, -0.17, true)).toBe('inactive');
    expect(noctilucentSkipReason(vacuumRing, -0.17, true)).toBe('vacuum');
    expect(noctilucentSkipReason(wreckedRing, -0.17, true)).toBe('wrecked');
    expect(noctilucentSkipReason(cylinderA, -0.17, true)).toBe('cylinder');
    expect(noctilucentSkipReason(cylinderB, -0.17, true)).toBe('cylinder');
    expect(noctilucentSkipReason(ring, -0.05, true)).toBe('daylight');
    expect(noctilucentSkipReason(ring, 0.25, true)).toBe('daylight');
    expect(noctilucentSkipReason(ring, -0.32, true)).toBe('deep-night');
    expect(noctilucentSkipReason(ring, -0.17, true)).toBe('ok');
  });

  it('packs exact left-handed Arcward camera basis matching frame/camera.ts, deterministic per-seed phase, and exact reducedMotion freeze', () => {
    const ringA = { ...debugRing(), seed: 506366n };
    const ringB = { ...debugRing(), seed: 99123456789n };
    const out = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
    const sunDir: [number, number, number] = [Math.cos(-0.175), 0, Math.sin(-0.175)];

    // Guard rails: uninitialized buffer, zero viewport, away-from-solar-horizon.
    expect(
      packNoctilucentCloudsInto(
        {
          ring: ringA,
          view: baseView(),
          width: 1280,
          height: 720,
          sunDir,
          timeS: 12,
          active: true,
          reducedMotion: false,
        },
        new Float32Array(4),
      ).skipReason,
    ).toBe('uninitialized');
    expect(
      packNoctilucentCloudsInto(
        {
          ring: ringA,
          view: baseView(),
          width: 0,
          height: 720,
          sunDir,
          timeS: 12,
          active: true,
          reducedMotion: false,
        },
        out,
      ).skipReason,
    ).toBe('zero-viewport');
    expect(
      packNoctilucentCloudsInto(
        {
          ring: ringA,
          view: baseView({ yaw: Math.PI, pitch: 0.1 }),
          width: 1280,
          height: 720,
          sunDir,
          timeS: 12,
          active: true,
          reducedMotion: false,
        },
        out,
      ).skipReason,
    ).toBe('away-from-solar-horizon');
    expect(
      packNoctilucentCloudsInto(
        {
          ring: ringA,
          view: baseView({ yaw: 0, pitch: 1.45 }),
          width: 1280,
          height: 720,
          sunDir,
          timeS: 12,
          active: true,
          reducedMotion: false,
        },
        out,
      ).skipReason,
    ).toBe('away-from-solar-horizon');

    // Exact left-handed Arcward camera basis at yaw = 0, pitch = 0, fov = 90 deg, aspect = 16/9, with zero-alloc resultOut reuse.
    const reusableResult = { skipReason: 'uninitialized' as const, strength: 0 };
    const res = packNoctilucentCloudsInto(
      {
        ring: ringA,
        view: baseView({ yaw: 0, pitch: 0, fovRad: Math.PI / 2 }),
        width: 1600,
        height: 900,
        sunDir,
        timeS: 45.25,
        active: true,
        reducedMotion: false,
      },
      out,
      reusableResult,
    );
    expect(res).toBe(reusableResult);
    expect(res.skipReason).toBe('ok');
    expect(res.strength).toBeGreaterThan(0.8);
    expect(out[0]).toBeCloseTo(1, 5); // camFwd.x
    expect(out[3]).toBeCloseTo(1, 5); // invTanHalfFov
    expect(out[4]).toBeCloseTo(0, 5); // unit camRight.x
    expect(out[5]).toBeCloseTo(1, 5); // unit camRight.y (+u right!)
    expect(out[7]).toBeCloseTo(900 / 1600, 5); // invTanHalfFovAspect
    expect(out[10]).toBeCloseTo(1, 5); // unit camUp.z (+Z up!)
    expect(out[12]).toBeCloseTo(1, 5); // sunHoriz.x
    expect(out[15]).toBeCloseTo(1, 5); // sunRight.y
    expect(out[17]).toBeCloseTo(45.25, 4); // live animTimeS
    expect(out[18]).toBeCloseTo(NOCTILUCENT_MAX_HDR, 5);

    // Distinct deterministic per-seed phase + exact reducedMotion freeze to 0.
    expect(noctilucentSeedPhase(ringA.seed)).not.toBe(noctilucentSeedPhase(ringB.seed));
    const outRm = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
    const resRm = packNoctilucentCloudsInto(
      {
        ring: ringB,
        view: baseView({ yaw: 0, pitch: 0.14, fovRad: Math.PI / 2 }),
        width: 1600,
        height: 900,
        sunDir,
        timeS: 999.9,
        active: true,
        reducedMotion: true,
      },
      outRm,
    );
    expect(resRm.skipReason).toBe('ok');
    expect(outRm[17]).toBe(0);
    expect(outRm[19]).not.toBe(out[19]);
  });

  it('composes shader-f16 and f32 WGSL cleanly with zero pow(), zero atan2/asin, zero derivatives, and horizon/azimuth early-out before depthTex', () => {
    const f32Wgsl = buildNoctilucentCloudsShaderWgsl(false);
    const f16Wgsl = buildNoctilucentCloudsShaderWgsl(true);

    expect(NOCTILUCENT_CLOUDS_SHADER_WGSL).toBe(f32Wgsl);
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f32Wgsl).toContain('alias ncf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias ncf16 = f16;');
    expect(f16Wgsl).toContain('alias ncvec3 = vec3<f16>;');

    expect(f32Wgsl).not.toMatch(/\bpow\s*\(/);
    expect(f32Wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth|atan2|asin)\s*\(/);

    const earlyIdx = f32Wgsl.indexOf('horizDot <= 0.34');
    const depthIdx = f32Wgsl.indexOf('textureLoad(depthTex');
    expect(earlyIdx).toBeGreaterThan(0);
    expect(depthIdx).toBeGreaterThan(earlyIdx);
    expect(f32Wgsl).toContain('sceneDepth > 1e-6');
    expect(f32Wgsl).toContain('override NC_HW_DEPTH: bool = false;');
    expect(f32Wgsl).not.toMatch(/\bdiscard\s*;/);
  });

  it('coalesces into depthless & read-only-depth sharedColorPass with HiFi-TAA internal viewport, falls back on writable depth, and handles mid-init destroy()', async () => {
    const ring = debugRing();
    const { device, destroyed, createRenderPipelineAsync } = makeMockDevice(true);
    const pass = createNoctilucentCloudsPass();
    pass.setDebugOverride({ sunDir: [Math.cos(-0.175), 0, Math.sin(-0.175)] });
    await pass.init(device, ring);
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
    expect(sharedEnc1.draw).toHaveBeenCalledWith(NOCTILUCENT_VERTEX_COUNT, 1, 0, 0);

    // 2. Read-only-depth sharedColorPass coalesces cleanly.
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
    expect(sharedEnc2.draw).toHaveBeenCalledWith(NOCTILUCENT_VERTEX_COUNT, 1, 0, 0);

    // 3. Writable-depth sharedColorPass falls back to standalone color-only pass with HiFi-TAA internal viewport.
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
    expect(fallbackEnc.draw).toHaveBeenCalledWith(NOCTILUCENT_VERTEX_COUNT, 1, 0, 0);
    expect(fallbackEnc.end).toHaveBeenCalledTimes(1);
    // Verify ro-depth pipeline uses greater-equal HW Early-Z with NC_HW_DEPTH=1.
    const pipeCalls = createRenderPipelineAsync.mock.calls.map(
      (c) => c[0] as GPURenderPipelineDescriptor,
    );
    expect(pipeCalls).toHaveLength(2);
    expect(pipeCalls[0]?.depthStencil).toBeUndefined();
    expect(pipeCalls[1]?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(pipeCalls[1]?.depthStencil?.depthWriteEnabled).toBe(false);
    expect(pipeCalls[1]?.fragment?.constants).toEqual({ NC_HW_DEPTH: 1 });

    pass.destroy();
    expect(destroyed).toContain('noctilucent-clouds.uniforms');
    expect(pass.stats.lastSkipReason).toBe('uninitialized');

    // 4. Mid-init destroy() aborts cleanly without leaving resources behind.
    let resolvePipe!: (v: { label: string }) => void;
    const slowDevice = makeMockDevice(false);
    slowDevice.createRenderPipelineAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePipe = resolve;
        }),
    );
    const pass2 = createNoctilucentCloudsPass();
    const initPromise = pass2.init(slowDevice.device, ring);
    pass2.destroy();
    resolvePipe({ label: 'stale' });
    await initPromise;
    expect(pass2.stats.lastSkipReason).toBe('uninitialized');
    expect(slowDevice.buffers.length).toBe(0);
  });

  it('skips GPU uniform writes and bind-group creation when standalone or coalesced encoders are unavailable', async () => {
    const ring = debugRing();
    const { device } = makeMockDevice(true);
    const writeSpy = vi.spyOn(device.queue, 'writeBuffer');
    const bgSpy = vi.spyOn(device, 'createBindGroup');
    const pass = createNoctilucentCloudsPass();
    pass.setDebugOverride({ sunDir: [Math.cos(-0.175), 0, Math.sin(-0.175)] });
    await pass.init(device, ring);
    writeSpy.mockClear();
    bgSpy.mockClear();

    const depthView = { label: 'depth' } as unknown as GPUTextureView;
    const colorView = { label: 'color' } as unknown as GPUTextureView;

    // Standalone encode without encoder.beginRenderPass skips before uploading uniforms or allocating bind groups.
    pass.encode({
      encoder: {} as unknown as GPUCommandEncoder,
      colorView,
      depthView,
      width: 1280,
      height: 720,
      timeS: 12,
      ring,
      view: baseView(),
    } as unknown as HifiFrameContext);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(writeSpy).not.toHaveBeenCalled();
    expect(bgSpy).not.toHaveBeenCalled();

    // Shared color pass missing .encoder + missing standalone beginRenderPass also skips cleanly.
    pass.encode({
      encoder: {} as unknown as GPUCommandEncoder,
      colorView,
      depthView,
      width: 1280,
      height: 720,
      timeS: 12,
      ring,
      view: baseView(),
      sharedColorPass: {
        encoder: undefined as unknown as GPURenderPassEncoder,
        hasDepth: false,
        hasReadOnlyDepth: false,
      },
    } as unknown as HifiFrameContext);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');
    expect(writeSpy).not.toHaveBeenCalled();
    expect(bgSpy).not.toHaveBeenCalled();

    // When sharedColorPass lacks .encoder but standalone beginRenderPass exists, standalone draw succeeds.
    const fallbackEnc = makeMockPassEncoder();
    const cmdEnc = { beginRenderPass: vi.fn(() => fallbackEnc) };
    pass.encode({
      encoder: cmdEnc as unknown as GPUCommandEncoder,
      colorView,
      depthView,
      width: 1280,
      height: 720,
      timeS: 12,
      ring,
      view: baseView(),
      sharedColorPass: {
        encoder: undefined as unknown as GPURenderPassEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    } as unknown as HifiFrameContext);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(cmdEnc.beginRenderPass).toHaveBeenCalledTimes(1);
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(bgSpy).toHaveBeenCalledTimes(1);

    pass.destroy();
  });
});
