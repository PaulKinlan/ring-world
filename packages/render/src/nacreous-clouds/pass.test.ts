import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { createNacreousCloudsScratch, packNacreousCloudsInto } from './model.ts';
import {
  createNacreousCloudsPass,
  flag,
  NACREOUS_CLOUDS_PASS_ORDER,
  NACREOUS_CLOUDS_SHADER_F16_WGSL,
  NACREOUS_CLOUDS_SHADER_WGSL,
} from './pass.ts';
import { NACREOUS_CLOUDS_MAX_HDR, NACREOUS_CLOUDS_UNIFORM_FLOATS } from './types.ts';

function openRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 2_000_000,
    circumferenceM: 2_000_000 * 2 * Math.PI,
    ends: undefined,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
    ...overrides,
  };
}

function cylinderRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands: 6,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 120,
    yaw: 0.38,
    pitch: 0.27,
    fovRad: 1.0472,
    timeS: 0,
    ...overrides,
  } as ViewState;
}

function makeMockDevice(opts: { hasF16?: boolean; deferPipeline?: boolean } = {}) {
  let resolvePipeline: ((p: GPURenderPipeline) => void) | null = null;
  let createBufferCount = 0;
  let destroyBufferCount = 0;
  let writeBufferCount = 0;
  const shaderLabels: string[] = [];

  const mockPipeline = { label: 'nacreous-clouds-pipe' } as unknown as GPURenderPipeline;
  const mockDevice = {
    features: new Set(opts.hasF16 ? ['shader-f16'] : []),
    createShaderModule(desc: { label?: string; code: string }) {
      shaderLabels.push(desc.label ?? '');
      return { code: desc.code } as unknown as GPUShaderModule;
    },
    createBindGroupLayout() {
      return {} as unknown as GPUBindGroupLayout;
    },
    createPipelineLayout() {
      return {} as unknown as GPUPipelineLayout;
    },
    createRenderPipelineAsync() {
      if (opts.deferPipeline) {
        return new Promise<GPURenderPipeline>((res) => {
          resolvePipeline = res;
        });
      }
      return Promise.resolve(mockPipeline);
    },
    createBuffer() {
      createBufferCount++;
      return {
        destroy() {
          destroyBufferCount++;
        },
      } as unknown as GPUBuffer;
    },
    createBindGroup() {
      return {} as unknown as GPUBindGroup;
    },
    queue: {
      writeBuffer() {
        writeBufferCount++;
      },
    },
  } as unknown as GPUDevice;

  return {
    device: mockDevice,
    shaderLabels,
    resolveDeferred: () => resolvePipeline?.(mockPipeline),
    stats: () => ({ createBufferCount, destroyBufferCount, writeBufferCount }),
  };
}

function makeMockCtx(
  ring: RingSpec,
  view: ViewState,
  extra: {
    sharedMode?: 'none' | 'depthless' | 'readonly-depth' | 'writable-depth';
    internalWidth?: number;
    internalHeight?: number;
  } = {},
) {
  let standaloneDraws = 0;
  let sharedDraws = 0;
  let viewportArgs: number[] | null = null;

  const standaloneEncoder = {
    setPipeline() {},
    setBindGroup() {},
    draw() {
      standaloneDraws++;
    },
    end() {},
  };

  const sharedEncoder = {
    setViewport(x: number, y: number, w: number, h: number) {
      viewportArgs = [x, y, w, h];
    },
    setPipeline() {},
    setBindGroup() {},
    draw() {
      sharedDraws++;
    },
  };

  const sharedColorPass =
    extra.sharedMode === 'depthless'
      ? { encoder: sharedEncoder, hasDepth: false, hasReadOnlyDepth: false }
      : extra.sharedMode === 'readonly-depth'
        ? { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true }
        : extra.sharedMode === 'writable-depth'
          ? { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: false }
          : undefined;

  const ctx = {
    ring,
    view,
    timeS: view.timeS,
    width: 1920,
    height: 1080,
    frameUniforms: { id: 'frame-u' } as unknown as GPUBuffer,
    colorView: { id: 'color-v' } as unknown as GPUTextureView,
    depthView: { id: 'depth-v' } as unknown as GPUTextureView,
    encoder: {
      beginRenderPass() {
        return standaloneEncoder;
      },
    } as unknown as GPUCommandEncoder,
    targets:
      extra.internalWidth !== undefined && extra.internalHeight !== undefined
        ? { internalWidth: extra.internalWidth, internalHeight: extra.internalHeight }
        : undefined,
    sharedColorPass,
  } as unknown as FrameContext;

  return {
    ctx,
    stats: () => ({ standaloneDraws, sharedDraws, viewportArgs }),
  };
}

describe('NacreousCloudsPass (Node unit & contract tests)', () => {
  it('auto-discovers cleanly behind ?flags=nacreous-clouds at unused order 354', () => {
    expect(flag).toBe('nacreous-clouds');
    expect(NACREOUS_CLOUDS_PASS_ORDER).toBe(354);

    const discovered = discoverPasses();
    const withoutFlag = enabledPasses(discovered, new Set());
    expect(withoutFlag.some((p) => p.id === 'nacreous-clouds')).toBe(false);

    const withFlag = enabledPasses(discovered, new Set(['nacreous-clouds']));
    const entry = withFlag.find((p) => p.id === 'nacreous-clouds');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('nacreous-clouds');
    expect(inst?.order).toBe(354);
  });

  it('fast-skips cylinders, vacuum, wrecked, deep-night, high-sun, away-from-sun, and disabled overrides with 0 draws', () => {
    const scratch = createNacreousCloudsScratch();
    const out = new Float32Array(NACREOUS_CLOUDS_UNIFORM_FLOATS);
    const view = baseView();
    const activeOvr = { sunElevRad: 0.04, sunAzRad: 0 };

    expect(
      packNacreousCloudsInto(cylinderRing(), view, 0, 1920, 1080, false, activeOvr, scratch, out),
    ).toMatchObject({ active: false, reason: 'cylinder' });

    expect(
      packNacreousCloudsInto(
        openRing({ atmosphere: { ...debugRing().atmosphere, density: 0.01 } }),
        view,
        0,
        1920,
        1080,
        false,
        activeOvr,
        scratch,
        out,
      ),
    ).toMatchObject({ active: false, reason: 'vacuum' });

    expect(
      packNacreousCloudsInto(
        { ...openRing(), condition: 'wrecked' } as unknown as RingSpec,
        view,
        0,
        1920,
        1080,
        false,
        activeOvr,
        scratch,
        out,
      ),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    expect(
      packNacreousCloudsInto(
        openRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: -0.15, sunAzRad: 0 },
        scratch,
        out,
      ),
    ).toMatchObject({ active: false, reason: 'deep-night' });

    expect(
      packNacreousCloudsInto(
        openRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunAzRad: 0 },
        scratch,
        out,
      ),
    ).toMatchObject({ active: false, reason: 'high-sun' });

    // Looking 180° opposite the sun with 60° FOV -> conservative 0-draw away-from-sun skip
    expect(
      packNacreousCloudsInto(
        openRing(),
        baseView({ yaw: Math.PI, pitch: 0.1 }),
        0,
        1920,
        1080,
        false,
        activeOvr,
        scratch,
        out,
      ),
    ).toMatchObject({ active: false, reason: 'away-from-sun' });

    expect(
      packNacreousCloudsInto(
        openRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.04, sunAzRad: 0, strength: 0 },
        scratch,
        out,
      ),
    ).toMatchObject({ active: false, reason: 'disabled' });
  });

  it('activates cleanly in solar twilight with left-handed Arcward basis, 0.22 HDR cap, and reducedMotion freeze', () => {
    const scratch = createNacreousCloudsScratch();
    const out = new Float32Array(NACREOUS_CLOUDS_UNIFORM_FLOATS);
    const ring = openRing();

    const res = packNacreousCloudsInto(
      ring,
      baseView({ yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      false,
      { sunElevRad: 0.03, sunAzRad: 0 },
      scratch,
      out,
    );
    expect(res.active).toBe(true);
    expect(res.reason).toBe('active');
    expect(res.strength).toBeGreaterThan(0.7);
    // Left-handed Arcward camera basis at yaw=0, pitch=0: fwd=(1,0,0), right=(0,1,0), up=(0,0,1)
    expect(out[0]).toBeCloseTo(1, 5);
    expect(out[1]).toBeCloseTo(0, 5);
    expect(out[2]).toBeCloseTo(0, 5);
    expect(out[4]).toBeCloseTo(0, 5);
    expect(out[5]).toBeCloseTo(1, 5);
    expect(out[6]).toBeCloseTo(0, 5);
    expect(out[8]).toBeCloseTo(0, 5);
    expect(out[9]).toBeCloseTo(0, 5);
    expect(out[10]).toBeCloseTo(1, 5);
    expect(out[11]).toBeCloseTo(NACREOUS_CLOUDS_MAX_HDR, 5);
    expect(out[16]).toBeCloseTo(42, 5);
    expect(out[18]).toBe(0);

    // reducedMotion freezes animTimeS to exact 0
    const frozen = packNacreousCloudsInto(
      ring,
      baseView({ yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      true,
      { sunElevRad: 0.03, sunAzRad: 0 },
      scratch,
      out,
    );
    expect(frozen.active).toBe(true);
    expect(out[16]).toBe(0);
    expect(out[18]).toBe(1);
  });

  it('produces valid WGSL for both f32 and shader-f16 with open-sky depth gate and zero forbidden builtins', () => {
    for (const [label, wgsl] of [
      ['f32', NACREOUS_CLOUDS_SHADER_WGSL],
      ['f16', NACREOUS_CLOUDS_SHADER_F16_WGSL],
    ] as const) {
      expect(wgsl).toContain('sceneDepth > 1e-6');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      expect(wgsl).toContain('@vertex');
      expect(wgsl).toContain('@fragment');
      if (label === 'f16') {
        expect(wgsl).toContain('enable f16;');
        expect(wgsl).toContain('alias nc_f = f16;');
      } else {
        expect(wgsl).not.toContain('enable f16;');
        expect(wgsl).toContain('alias nc_f = f32;');
      }
    }
  });

  it('coalesces into depthless and read-only-depth sharedColorPass, falls back on writable depth, and handles dynres + f16 + stale init + destroy', async () => {
    const ring = openRing();
    const view = baseView();

    const f16Mock = makeMockDevice({ hasF16: true });
    const pass = createNacreousCloudsPass();
    await pass.init(f16Mock.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(f16Mock.shaderLabels).toContain('nacreous-clouds.f16');

    pass.setDebugOverride({ sunElevRad: 0.04, sunAzRad: 0 });

    const depthless = makeMockCtx(ring, view, {
      sharedMode: 'depthless',
      internalWidth: 1280,
      internalHeight: 720,
    });
    pass.encode(depthless.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(depthless.stats().sharedDraws).toBe(1);
    expect(depthless.stats().standaloneDraws).toBe(0);
    expect(depthless.stats().viewportArgs).toEqual([0, 0, 1280, 720]);

    const roDepth = makeMockCtx(ring, view, { sharedMode: 'readonly-depth' });
    pass.encode(roDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(roDepth.stats().sharedDraws).toBe(1);

    const rwDepth = makeMockCtx(ring, view, { sharedMode: 'writable-depth' });
    pass.encode(rwDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(rwDepth.stats().sharedDraws).toBe(0);
    expect(rwDepth.stats().standaloneDraws).toBe(1);

    const cylCtx = makeMockCtx(cylinderRing(), view, { sharedMode: 'depthless' });
    pass.encode(cylCtx.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(cylCtx.stats().sharedDraws).toBe(0);

    pass.destroy();
    expect(f16Mock.stats().destroyBufferCount).toBe(1);
    pass.encode(depthless.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const deferredMock = makeMockDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createNacreousCloudsPass();
    const initPromise = pass2.init(deferredMock.device, ring);
    pass2.destroy();
    deferredMock.resolveDeferred();
    await initPromise;
    expect(deferredMock.stats().createBufferCount).toBe(0);
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = openRing();
    const view = baseView();
    const scratch = createNacreousCloudsScratch();
    const out = new Float32Array(NACREOUS_CLOUDS_UNIFORM_FLOATS);
    const override = { sunElevRad: 0.04, sunAzRad: 0 };

    const n = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packNacreousCloudsInto(
          ring,
          view,
          42 + i * 0.016,
          1920,
          1080,
          false,
          override,
          scratch,
          out,
        );
      }
    });
    const perFrameMs = m.normalisedMs / n;
    // Real budget: < 0.05 ms/frame (50,000 ns); CI cap is 10x = 0.5 ms per Rule 9.
    console.info(
      `[nacreous-clouds] packNacreousCloudsInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame (${perFrameMs.toFixed(5)} ms)`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('configures sector-quads draw(12), greater-equal ro-depth Early-Z pipeline, VS depthTex visibility, and standalone viewport/guards', async () => {
    for (const wgsl of [NACREOUS_CLOUDS_SHADER_WGSL, NACREOUS_CLOUDS_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('override NC_HW_DEPTH: bool = false;');
      expect(wgsl).toContain('textureDimensions(depthTex, 0)');
      expect(wgsl).toContain('sideDot * in.sideSign < 0.0');
      expect(wgsl).toContain('if (!NC_HW_DEPTH)');
      expect(wgsl).toContain('if (lensA.x > 0.0)');
    }

    const pipeDescs: GPURenderPipelineDescriptor[] = [];
    const bglDescs: GPUBindGroupLayoutDescriptor[] = [];
    const { device } = makeMockDevice({ hasF16: false });
    const mockDev = device as unknown as {
      createBindGroupLayout: (d: GPUBindGroupLayoutDescriptor) => GPUBindGroupLayout;
      createRenderPipelineAsync: (d: GPURenderPipelineDescriptor) => Promise<GPURenderPipeline>;
    };
    mockDev.createBindGroupLayout = vi.fn((d: GPUBindGroupLayoutDescriptor) => {
      bglDescs.push(d);
      return {} as GPUBindGroupLayout;
    });
    mockDev.createRenderPipelineAsync = vi.fn(async (d: GPURenderPipelineDescriptor) => {
      pipeDescs.push(d);
      return { label: d.label ?? 'pipe' } as unknown as GPURenderPipeline;
    });

    const ring = openRing();
    const pass = createNacreousCloudsPass();
    pass.setDebugOverride({ sunElevRad: 0.04, sunAzRad: 0 });
    await pass.init(device, ring);

    const bglEntries = [...(bglDescs[0]?.entries ?? [])];
    expect(bglEntries.find((e) => e.binding === 1)?.visibility).toBe(0x3);
    expect(bglEntries.find((e) => e.binding === 2)?.visibility).toBe(0x3);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.depthStencil).toBeUndefined();
    expect(pipeDescs[1]?.depthStencil).toEqual({
      format: 'depth32float',
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });
    expect(pipeDescs[1]?.fragment?.constants).toEqual({ NC_HW_DEPTH: 1 });

    const sharedSetViewport = vi.fn();
    const sharedSetScissorRect = vi.fn();
    const sharedSetPipe = vi.fn();
    const sharedDraw = vi.fn();
    const sharedEnc = {
      setViewport: sharedSetViewport,
      setScissorRect: sharedSetScissorRect,
      setPipeline: sharedSetPipe,
      setBindGroup: vi.fn(),
      draw: sharedDraw,
    } as unknown as GPURenderPassEncoder;
    const baseCtx = {
      ring: openRing(),
      view: baseView(),
      timeS: 0,
      width: 1920,
      height: 1080,
      frameUniforms: { id: 'f' } as unknown as GPUBuffer,
      colorView: { id: 'c' } as unknown as GPUTextureView,
      depthView: { id: 'd' } as unknown as GPUTextureView,
      encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
      targets: { internalWidth: 640, internalHeight: 360 },
    };

    pass.encode({
      ...baseCtx,
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as FrameContext);
    expect((sharedSetPipe.mock.calls[0]?.[0] as { label?: string })?.label).toBe(
      'nacreous-clouds (ro-depth)',
    );
    expect(sharedSetViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(sharedSetScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(sharedDraw).toHaveBeenCalledWith(12, 1);

    const saViewport = vi.fn();
    const saScissor = vi.fn();
    const saSetPipe = vi.fn();
    const saDraw = vi.fn();
    const saEnd = vi.fn();
    pass.encode({
      ...baseCtx,
      encoder: {
        beginRenderPass: vi.fn(() => ({
          setViewport: saViewport,
          setScissorRect: saScissor,
          setPipeline: saSetPipe,
          setBindGroup: vi.fn(),
          draw: saDraw,
          end: saEnd,
        })),
      } as unknown as GPUCommandEncoder,
    } as unknown as FrameContext);
    expect(pass.lastCoalesced).toBe(false);
    expect(saViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(saScissor).toHaveBeenCalledWith(0, 0, 640, 360);
    expect((saSetPipe.mock.calls[0]?.[0] as { label?: string })?.label).toBe('nacreous-clouds');
    expect(saDraw).toHaveBeenCalledWith(12, 1);
    expect(saEnd).toHaveBeenCalledTimes(1);

    pass.encode({
      ...baseCtx,
      encoder: {} as unknown as GPUCommandEncoder,
    } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const throwingEnd = vi.fn();
    expect(() =>
      pass.encode({
        ...baseCtx,
        encoder: {
          beginRenderPass: vi.fn(() => ({
            setViewport: vi.fn(),
            setScissorRect: vi.fn(),
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: () => {
              throw new Error('boom');
            },
            end: throwingEnd,
          })),
        } as unknown as GPUCommandEncoder,
      } as unknown as FrameContext),
    ).toThrow('boom');
    expect(throwingEnd).toHaveBeenCalledTimes(1);
    pass.destroy();
  });
});
