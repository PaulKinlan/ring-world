import type { RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createSunPillarsScratch,
  packSunPillarsInto,
  sunPillarsOneillBandPairCount,
  wrapSunPillarsAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  createSunPillarsPass,
  flag,
  SUN_PILLARS_PASS_ORDER,
  SUN_PILLARS_SHADER_F16_WGSL,
  SUN_PILLARS_SHADER_WGSL,
  SunPillarsPass,
} from './pass.ts';
import {
  SUN_PILLARS_FLAG,
  SUN_PILLARS_MAX_HDR,
  SUN_PILLARS_UNIFORM_BYTES,
  SUN_PILLARS_UNIFORM_FLOATS,
} from './types.ts';

function orbitalRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
    ...overrides,
  };
}

function defaultView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 40,
    yaw: 0,
    pitch: 0.1,
    fovRad: 1.1,
    timeS: 0,
    ...overrides,
  } as ViewState;
}

function makeMockGpu(options: { hasF16?: boolean; deferAsync?: boolean } = {}) {
  const destroyed: string[] = [];
  const draws: number[] = [];
  const shaderCodes: string[] = [];
  let passBegins = 0;
  let passEnds = 0;
  const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];

  const makeEncoder = (isShared: boolean) =>
    ({
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn((vertexCount: number) => {
        draws.push(vertexCount);
      }),
      end: vi.fn(() => {
        if (!isShared) passEnds++;
      }),
    }) as unknown as GPURenderPassEncoder;

  const features = new Set<string>(options.hasF16 ? ['shader-f16'] : []);
  const device = {
    features,
    createShaderModule: vi.fn((desc: { code: string }) => {
      shaderCodes.push(desc.code);
      return {} as GPUShaderModule;
    }),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
    createRenderPipelineAsync: vi.fn(() => {
      if (options.deferAsync) {
        return new Promise<GPURenderPipeline>((res) => {
          pendingResolvers.push(res);
        });
      }
      return Promise.resolve({} as GPURenderPipeline);
    }),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createBuffer: vi.fn((desc: { label?: string }) => ({
      destroy: () => destroyed.push(desc.label ?? 'buf'),
    })),
    queue: { writeBuffer: vi.fn() },
  } as unknown as GPUDevice;

  const frameUniforms = { label: 'frame' } as unknown as GPUBuffer;
  const depthView = { label: 'depth' } as unknown as GPUTextureView;

  const makeCtx = (
    ring: RingSpec,
    overrides: {
      view?: Partial<ViewState>;
      sharedMode?: 'none' | 'depthless' | 'readonly-depth' | 'writable-depth';
      timeS?: number;
    } = {},
  ): HifiFrameContext => {
    const sharedEnc = makeEncoder(true);
    const standaloneEnc = makeEncoder(false);
    const mode = overrides.sharedMode ?? 'depthless';
    const sharedColorPass =
      mode === 'none'
        ? undefined
        : mode === 'depthless'
          ? { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: false }
          : mode === 'readonly-depth'
            ? { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true }
            : { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: false };
    return {
      ring,
      device,
      encoder: {
        beginRenderPass: vi.fn(() => {
          passBegins++;
          return standaloneEnc;
        }),
      } as unknown as GPUCommandEncoder,
      colorView: { label: 'color' } as unknown as GPUTextureView,
      depthView,
      frameUniforms,
      width: 1920,
      height: 1080,
      timeS: overrides.timeS ?? 0,
      dtS: 1 / 60,
      quality: 'high',
      view: defaultView(overrides.view),
      sharedColorPass,
    } as unknown as HifiFrameContext;
  };

  return {
    device,
    makeCtx,
    destroyed,
    draws,
    shaderCodes,
    getPassBegins: () => passBegins,
    getPassEnds: () => passEnds,
    resolveAllAsync: () => {
      while (pendingResolvers.length > 0) pendingResolvers.pop()?.({} as GPURenderPipeline);
    },
  };
}

describe('SunPillarsPass (?flags=sun-pillars)', () => {
  it('auto-discovers behind ?flags=sun-pillars at order 363', () => {
    const all = [{ id: 'sun-pillars', module: localPassModule }] satisfies PassEntry[];
    const off = enabledPasses(all, new Set());
    const on = enabledPasses(all, new Set([SUN_PILLARS_FLAG]));
    expect(off.some((p) => p.id === 'sun-pillars')).toBe(false);
    const entry = on.find((p) => p.id === 'sun-pillars');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('sun-pillars');
    expect(inst?.order).toBe(SUN_PILLARS_PASS_ORDER);
    expect(SUN_PILLARS_PASS_ORDER).toBe(363);
    expect(flag).toBe(SUN_PILLARS_FLAG);
  });

  it('fast-skips vacuum, wrecked, enclosed Option A cylinders, deep night, and high noon; separates pillar, CZA, and elevated subsun weights', () => {
    const out = new Float32Array(SUN_PILLARS_UNIFORM_FLOATS);
    expect(out.byteLength).toBe(SUN_PILLARS_UNIFORM_BYTES);
    const scratch = createSunPillarsScratch();
    const open = orbitalRing();
    const view = defaultView();

    expect(
      packSunPillarsInto(
        orbitalRing({ atmosphere: { ...open.atmosphere, density: 0 } }),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.1 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'vacuum' });

    const wrecked = { ...open, condition: 'wrecked' } as unknown as RingSpec;
    expect(
      packSunPillarsInto(
        wrecked,
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.1 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    expect(
      packSunPillarsInto(
        orbitalRing({ ends: 'caps', bands: 1 }),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.1 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'cylinder-enclosed' });

    expect(
      packSunPillarsInto(
        open,
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: -0.2 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'night' });

    expect(
      packSunPillarsInto(
        open,
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.9 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'high-noon' });

    // Low dawn/dusk sun at ground level: strong Vertical Sun Pillar, zero Subsun
    const low = packSunPillarsInto(
      open,
      view,
      0,
      1920,
      1080,
      false,
      { sunElevRad: 0.03, aglM: 40 },
      scratch,
      out,
      false,
    );
    expect(low.active).toBe(true);
    expect(low.pillarWeight).toBeGreaterThan(0.9);
    expect(low.czaWeight).toBe(0);
    expect(low.subsunWeight).toBe(0);
    expect(out[11]).toBeCloseTo(SUN_PILLARS_MAX_HDR, 6);

    // Mid-low sun (`sunElev = 0.36 rad ~ 21°`) at flight altitude (`AGL = 600 m`): CZA + Subsun active
    const fly = packSunPillarsInto(
      open,
      defaultView({ h: 600 }),
      0,
      1920,
      1080,
      false,
      { sunElevRad: 0.36, aglM: 600 },
      scratch,
      out,
      false,
    );
    expect(fly.active).toBe(true);
    expect(fly.czaWeight).toBeGreaterThan(0.9);
    expect(fly.subsunWeight).toBeGreaterThan(0.9);
    expect(fly.pillarWeight).toBe(0);
  });

  it('packs exact left-handed Arcward camera basis (camRight = (0, 1, 0) at yaw = 0), freezes reducedMotion, and meets CPU budget', async () => {
    const out = new Float32Array(SUN_PILLARS_UNIFORM_FLOATS);
    const scratch = createSunPillarsScratch();
    const ring = orbitalRing();
    const v0 = defaultView({ yaw: 0, pitch: 0 });
    const res = packSunPillarsInto(
      ring,
      v0,
      42.5,
      1920,
      1080,
      true,
      { sunElevRad: 0.15 },
      scratch,
      out,
      false,
    );
    expect(res).toBe(scratch.result);
    expect(res.active).toBe(true);
    expect(out[0]).toBeCloseTo(1, 6);
    expect(out[1]).toBeCloseTo(0, 6);
    expect(out[2]).toBeCloseTo(0, 6);
    expect(out[4]).toBeCloseTo(0, 6);
    expect(out[5]).toBeCloseTo(1, 6);
    expect(out[6]).toBeCloseTo(0, 6);
    expect(out[8]).toBeCloseTo(0, 6);
    expect(out[9]).toBeCloseTo(0, 6);
    expect(out[10]).toBeCloseTo(1, 6);
    expect(out[23]).toBe(0);
    expect(out[27]).toBe(1);

    // Rule 9 CPU budget check: real budget < 0.05 ms/frame, test cap = 10x (0.5 ms/frame).
    const n = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packSunPillarsInto(
          ring,
          v0,
          12.5,
          1920,
          1080,
          false,
          { sunElevRad: 0.15 },
          scratch,
          out,
          false,
        );
      }
    });
    const perFrameMs = m.normalisedMs / n;
    console.info(
      `[sun-pillars] packSunPillarsInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('enforces WGSL safety invariants on both f32 and shader-f16 shaders', () => {
    for (const src of [SUN_PILLARS_SHADER_WGSL, SUN_PILLARS_SHADER_F16_WGSL]) {
      expect(src).not.toContain('pow(');
      expect(src).not.toContain('dpdx(');
      expect(src).not.toContain('dpdy(');
      expect(src).not.toContain('fwidth(');
      expect(src).toContain('let isOpenSky = sceneDepth <= 1e-6;');
      expect(src).toContain('let minCos2 = select(0.1764, 0.7396, czaW <= 1e-4);');
    }
    expect(SUN_PILLARS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(SUN_PILLARS_SHADER_WGSL).not.toContain('enable f16;');
  });

  it('coalesces into depthless/read-only sharedColorPass, avoids writable depth, selects f16/f32, and cancels stale init', async () => {
    const gpuF16 = makeMockGpu({ hasF16: true });
    const ring = orbitalRing();
    const pass = createSunPillarsPass();
    await pass.init(gpuF16.device, ring);
    expect(gpuF16.shaderCodes).toHaveLength(0);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(true);
    expect(gpuF16.shaderCodes[0]).toContain('enable f16;');

    // High noon (s = 0 => sun overhead) -> 0 draws
    pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'depthless' }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('high-noon');

    // Golden-hour pillar via override -> coalesces in depthless & read-only depth
    pass.setDebugOverride({ sunElevRad: 0.08 });
    pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'depthless' }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);

    pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'readonly-depth' }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);

    // Writable depth -> falls back to standalone color-only pass and applies HiFi-TAA dynres viewport
    let capturedRp: GPURenderPassEncoder | null = null;
    const dynCtx = gpuF16.makeCtx(ring, { sharedMode: 'writable-depth' });
    const origBegin = dynCtx.encoder.beginRenderPass;
    dynCtx.encoder.beginRenderPass = vi.fn((desc: GPURenderPassDescriptor) => {
      capturedRp = origBegin(desc);
      return capturedRp;
    });
    (dynCtx as unknown as { targets: { internalWidth: number; internalHeight: number } }).targets =
      {
        internalWidth: 960,
        internalHeight: 540,
      };
    pass.encode(dynCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(gpuF16.draws.at(-1)).toBe(6);
    expect(gpuF16.getPassBegins()).toBe(1);
    expect(gpuF16.getPassEnds()).toBe(1);
    expect(
      (capturedRp as unknown as { setViewport: ReturnType<typeof vi.fn> })?.setViewport,
    ).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(
      (capturedRp as unknown as { setScissorRect: ReturnType<typeof vi.fn> })?.setScissorRect,
    ).toHaveBeenCalledWith(0, 0, 960, 540);

    pass.destroy();
    expect(gpuF16.destroyed).toContain('sun-pillars-uniforms');

    // Stale async warmup cancelled cleanly
    const gpuSlow = makeMockGpu({ hasF16: false, deferAsync: true });
    const pass2 = new SunPillarsPass();
    await pass2.init(gpuSlow.device, ring);
    const p = pass2.warmupGpu();
    pass2.destroy();
    gpuSlow.resolveAllAsync();
    await p;
    pass2.encode(gpuSlow.makeCtx(ring, { sharedMode: 'depthless' }));
    expect(pass2.lastDrawCalls).toBe(0);
    expect(pass2.lastSkipReason).toBe('uninitialized');
  });

  it('switches cleanly between SP_HW_DEPTH hw-z (sky-only) and always (subsun) ro-depth pipelines and guards bad standalone encoders', async () => {
    const pipeDescs: GPURenderPipelineDescriptor[] = [];
    const setPipes: unknown[] = [];
    let writeCalls = 0;
    const sharedEnc = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: (p: unknown) => setPipes.push(p),
      setBindGroup: () => {},
      draw: () => {},
      end: () => {},
    } as unknown as GPURenderPassEncoder;
    const device = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: (d: GPURenderPipelineDescriptor) => ({ label: d.label }),
      createRenderPipelineAsync: async (d: GPURenderPipelineDescriptor) => {
        pipeDescs.push(d);
        return { label: d.label };
      },
      createBindGroup: () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      queue: {
        writeBuffer: () => {
          writeCalls++;
        },
      },
    } as unknown as GPUDevice;

    const ring = orbitalRing();
    const pass = new SunPillarsPass();
    await pass.init(device, ring);
    expect(pipeDescs.length).toBe(0);
    await pass.warmupGpu();

    expect(pipeDescs.length).toBe(3);
    const roAlways = pipeDescs.find((d) => d.label === 'sun-pillars (ro-depth)');
    const roHwZ = pipeDescs.find((d) => d.label === 'sun-pillars (ro-depth hw-z)');
    expect(roAlways?.depthStencil?.depthCompare).toBe('always');
    expect(roHwZ?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(roHwZ?.fragment?.constants).toEqual({ SP_HW_DEPTH: 1 });

    // Invalid standalone encoder skips before queue.writeBuffer
    pass.setDebugOverride({ sunElevRad: 0.03, aglM: 40 });
    pass.encode({
      ring,
      device,
      encoder: {} as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1920,
      height: 1080,
      timeS: 0,
      dtS: 1 / 60,
      quality: 'high',
      view: defaultView({ h: 40 }),
    } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCalls).toBe(0);

    // Ground-level pillar (subsunWeight == 0) uses hw-z Early-Z pipeline
    pass.encode({
      ring,
      device,
      encoder: {} as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1920,
      height: 1080,
      timeS: 0,
      dtS: 1 / 60,
      quality: 'high',
      view: defaultView({ h: 40 }),
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as never);
    expect(pass.lastCoalesced).toBe(true);
    expect((setPipes[0] as { label?: string })?.label).toBe('sun-pillars (ro-depth hw-z)');

    // Elevated aviation subsun (subsunWeight > 1e-4) switches to always ro-depth so sceneDepth <= 0.02 renders
    pass.setDebugOverride({ sunElevRad: 0.36, aglM: 600 });
    pass.encode({
      ring,
      device,
      encoder: {} as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1920,
      height: 1080,
      timeS: 0,
      dtS: 1 / 60,
      quality: 'high',
      view: defaultView({ h: 600 }),
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as never);
    expect(pass.lastCoalesced).toBe(true);
    expect((setPipes[1] as { label?: string })?.label).toBe('sun-pillars (ro-depth)');
    pass.destroy();
  });

  it('enforces hue-preserving Metal-3 WGSL, Option B defaulted-bands parity, overflow-safe wrap, f16->f32 fallback & 0-byte uniform dedup', async () => {
    for (const src of [SUN_PILLARS_SHADER_WGSL, SUN_PILLARS_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bdiscard\b/i);
      expect(src).toContain('clampSunPillarsHdr');
    }

    const ring = orbitalRing();
    expect(sunPillarsOneillBandPairCount(ring)).toBe(0);
    expect(sunPillarsOneillBandPairCount({ ...ring, ends: 'caps', bands: 1 })).toBe(0);
    expect(sunPillarsOneillBandPairCount({ ...ring, ends: 'caps', bands: 6 })).toBe(3);
    expect(sunPillarsOneillBandPairCount({ ...ring, ends: 'caps', bands: 30 })).toBe(12);
    expect(
      sunPillarsOneillBandPairCount({
        ...ring,
        ends: 'caps',
        bands: undefined,
        generator: ' ONeill-Banded-V1 ',
      }),
    ).toBe(3);

    const out = new Float32Array(SUN_PILLARS_UNIFORM_FLOATS);
    const scratch = createSunPillarsScratch();
    expect(
      packSunPillarsInto(
        { ...ring, ends: 'caps', bands: undefined, generator: 'oneill-banded-v1' },
        defaultView(),
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.08 },
        scratch,
        out,
        false,
      ).active,
    ).toBe(true);

    const wrapped = wrapSunPillarsAbsS({ ts0: 1e305, s: 73 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);

    // f16 -> f32 compile fallback + coalesced draw without standalone colorView/encoder + 0-byte uniform dedup.
    let writeCalls = 0;
    let firstPipeFail = true;
    const fbDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        if (firstPipeFail) {
          firstPipeFail = false;
          throw new Error('f16 fail');
        }
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer: () => {
          writeCalls++;
        },
      },
    } as unknown as GPUDevice;

    const pass = new SunPillarsPass({ reducedMotion: true });
    await pass.init(fbDevice, ring);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(false);
    pass.setDebugOverride({ sunElevRad: 0.04, aglM: 40 });

    const sharedEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const coalescedOnlyCtx = {
      ring,
      depthView: { label: 'depth' } as unknown as GPUTextureView,
      frameUniforms: { label: 'frame' } as unknown as GPUBuffer,
      width: 1920,
      height: 1080,
      timeS: 10,
      view: defaultView({ timeS: 10 }),
      sharedColorPass: { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: false },
    } as unknown as HifiFrameContext;

    pass.encode(coalescedOnlyCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(SUN_PILLARS_UNIFORM_BYTES);
    expect(writeCalls).toBe(1);

    pass.encode({ ...coalescedOnlyCtx, timeS: 70, view: defaultView({ timeS: 70 }) } as never);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(1);
    pass.destroy();
  });
});
