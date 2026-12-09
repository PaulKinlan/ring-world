import { emptyViewState, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  HALO_22_DEG_RAD,
  HALO_SUNDOGS_FLAG,
  HALO_SUNDOGS_MAX_HDR,
  HALO_SUNDOGS_PASS_ORDER,
  HALO_SUNDOGS_UNIFORM_FLOATS,
  HALO_SUNDOGS_VERTEX_COUNT,
  haloSundogsSkipReason,
  packHaloSundogsInto,
} from './model.ts';
import {
  buildHaloSundogsShaderWgsl,
  createHaloSundogsPass,
  flag,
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

    const all = discoverPasses();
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
    expect(fallbackEnc.draw).toHaveBeenCalledWith(HALO_SUNDOGS_VERTEX_COUNT, 1, 0, 0);
    expect(fallbackEnc.end).toHaveBeenCalledTimes(1);

    pass.destroy();
    expect(destroyed).toContain('halo-sundogs.uniforms');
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
    const pass2 = createHaloSundogsPass();
    const initPromise = pass2.init(slowDevice.device, ring);
    pass2.destroy();
    resolvePipe({ label: 'stale' });
    await initPromise;
    expect(pass2.stats.lastSkipReason).toBe('uninitialized');
    expect(slowDevice.buffers.length).toBe(0);
  });

  it('configures greater-equal ro-depth Early-Z pipeline, VS depthTex visibility, and standalone guards', async () => {
    for (const wgsl of [HALO_SUNDOGS_SHADER_WGSL, buildHaloSundogsShaderWgsl(true)]) {
      expect(wgsl).toContain('override HS_HW_DEPTH: bool = false;');
      expect(wgsl).toContain('textureDimensions(depthTex, 0)');
      expect(wgsl).toContain('if (!HS_HW_DEPTH)');
    }

    const pipeDescs: GPURenderPipelineDescriptor[] = [];
    const bglDescs: GPUBindGroupLayoutDescriptor[] = [];
    const { device } = makeMockDevice(false);
    const mockDev = device as unknown as {
      createBindGroupLayout: ReturnType<typeof vi.fn>;
      createRenderPipelineAsync: ReturnType<typeof vi.fn>;
    };
    mockDev.createBindGroupLayout.mockImplementation((d: GPUBindGroupLayoutDescriptor) => {
      bglDescs.push(d);
      return { label: d.label };
    });
    mockDev.createRenderPipelineAsync.mockImplementation(async (d: GPURenderPipelineDescriptor) => {
      pipeDescs.push(d);
      return { label: d.label ?? 'pipe' };
    });

    const ring = { ...debugRing(), seed: 506360n };
    const pass = createHaloSundogsPass();
    pass.setDebugOverride({ sunDir: [1, 0, 0.25], sunVisible: 1, overcast: 0 });
    await pass.init(device, ring);

    const depthEntry = [...(bglDescs[0]?.entries ?? [])].find((e) => e.binding === 1);
    expect(depthEntry?.visibility).toBe(0x3);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.depthStencil).toBeUndefined();
    expect(pipeDescs[1]?.depthStencil).toEqual({
      format: 'depth32float',
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });
    expect(pipeDescs[1]?.fragment?.constants).toEqual({ HS_HW_DEPTH: 1 });

    const roEnc = makeMockPassEncoder();
    const baseCtx = {
      width: 1280,
      height: 720,
      timeS: 25,
      view: baseView(),
      colorView: { id: 'c' } as unknown as GPUTextureView,
      depthView: { id: 'd' } as unknown as GPUTextureView,
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      targets: { internalWidth: 640, internalHeight: 360 },
    };
    pass.encode({
      ...baseCtx,
      sharedColorPass: { encoder: roEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as HifiFrameContext);
    expect((roEnc.setPipeline.mock.calls[0]?.[0] as { label?: string })?.label).toBe(
      'halo-sundogs.pipeline (ro-depth)',
    );

    const saEnc = makeMockPassEncoder();
    pass.encode({
      ...baseCtx,
      encoder: { beginRenderPass: vi.fn(() => saEnc) } as unknown as GPUCommandEncoder,
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(saEnc.setViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(saEnc.setScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect((saEnc.setPipeline.mock.calls[0]?.[0] as { label?: string })?.label).toBe(
      'halo-sundogs.pipeline',
    );
    expect(saEnc.draw).toHaveBeenCalledWith(HALO_SUNDOGS_VERTEX_COUNT, 1, 0, 0);
    expect(saEnc.end).toHaveBeenCalledTimes(1);

    pass.encode({
      ...baseCtx,
      encoder: {} as unknown as GPUCommandEncoder,
    } as unknown as HifiFrameContext);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('uninitialized');

    const throwingEnd = vi.fn();
    expect(() =>
      pass.encode({
        ...baseCtx,
        encoder: {
          beginRenderPass: vi.fn(() => ({
            ...makeMockPassEncoder(),
            draw: () => {
              throw new Error('boom');
            },
            end: throwingEnd,
          })),
        } as unknown as GPUCommandEncoder,
      } as unknown as HifiFrameContext),
    ).toThrow('boom');
    expect(throwingEnd).toHaveBeenCalledTimes(1);
    pass.destroy();
  });
});
