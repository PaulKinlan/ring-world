import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createNacreousCloudsScratch,
  packNacreousCloudsInto,
  wrapNacreousCloudsAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  createNacreousCloudsPass,
  flag,
  NACREOUS_CLOUDS_PASS_ORDER,
  NACREOUS_CLOUDS_SHADER_F16_WGSL,
  NACREOUS_CLOUDS_SHADER_WGSL,
} from './pass.ts';
import {
  NACREOUS_CLOUDS_MAX_HDR,
  NACREOUS_CLOUDS_UNIFORM_BYTES,
  NACREOUS_CLOUDS_UNIFORM_FLOATS,
} from './types.ts';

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
  const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];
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
    createRenderPipeline() {
      return mockPipeline;
    },
    createRenderPipelineAsync() {
      if (opts.deferPipeline) {
        return new Promise<GPURenderPipeline>((res) => {
          pendingResolvers.push(res);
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
    resolveDeferred: () => {
      while (pendingResolvers.length > 0) {
        pendingResolvers.shift()?.(mockPipeline);
      }
    },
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

    const discovered = [{ id: 'nacreous-clouds', module: localPassModule }] satisfies PassEntry[];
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
      packNacreousCloudsInto(
        cylinderRing(),
        view,
        0,
        1920,
        1080,
        false,
        activeOvr,
        scratch,
        out,
        false,
      ),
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
        false,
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
        false,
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
        false,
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
        false,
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
        false,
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
        false,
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
      false,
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
      false,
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
      expect(wgsl).toContain('override NC_HW_DEPTH: bool = false;');
      expect(wgsl).toContain('NC_TAN_12');
      expect(wgsl).toContain('textureDimensions(depthTex, 0)');
      expect(wgsl).toContain('sceneDepth > 1e-6');
      expect(wgsl).toContain('clampNacreousCloudsHdr');
      expect(wgsl).toContain('out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);');
      expect(wgsl).not.toContain('out.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      expect(wgsl).not.toMatch(/\bdiscard\b/);
      expect(wgsl).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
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
    expect(f16Mock.shaderLabels).toHaveLength(0);
    await pass.warmupGpu();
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
    await pass2.init(deferredMock.device, ring);
    const warmupPromise = pass2.warmupGpu();
    pass2.destroy();
    deferredMock.resolveDeferred();
    await warmupPromise;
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
          false,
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

  it('compiles NC_HW_DEPTH greater-equal Early-Z pipeline, guards pre-writeBuffer standalone encoders, and clears attachments on throw', async () => {
    const ring = openRing();
    const view = baseView();
    const bglEntriesSeen: GPUBindGroupLayoutEntry[][] = [];
    const pipeDescs: GPURenderPipelineDescriptor[] = [];
    let writeCount = 0;

    const syncDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
        bglEntriesSeen.push(Array.from(desc.entries));
        return {} as GPUBindGroupLayout;
      },
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
        pipeDescs.push(desc);
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createBuffer: () => ({ destroy: () => {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer: () => {
          writeCount++;
        },
      },
    } as unknown as GPUDevice;

    const pass = createNacreousCloudsPass();
    await pass.init(syncDevice, ring);
    await pass.warmupGpu();
    pass.setDebugOverride({ sunElevRad: 0.04, sunAzRad: 0 });

    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.vertex.constants).toEqual({ NC_HW_DEPTH: 0 });
    expect(pipeDescs[0]?.fragment?.constants).toEqual({ NC_HW_DEPTH: 0 });
    expect(pipeDescs[0]?.depthStencil).toBeUndefined();
    expect(pipeDescs[1]?.vertex.constants).toEqual({ NC_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.fragment?.constants).toEqual({ NC_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.depthStencil).toMatchObject({
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });
    expect(bglEntriesSeen[0]?.map((e) => e.visibility)).toEqual([0x1, 0x2, 0x3]);

    // Missing colorView or bad encoder in standalone mode must bail before queue.writeBuffer.
    const missingColorCtx = {
      ring,
      view,
      timeS: view.timeS,
      width: 1280,
      height: 720,
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      encoder: { beginRenderPass: () => ({}) } as unknown as GPUCommandEncoder,
    } as unknown as FrameContext;
    pass.encode(missingColorCtx);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCount).toBe(0);

    const badEncoderCtx = {
      ...missingColorCtx,
      colorView: {} as GPUTextureView,
      encoder: {} as unknown as GPUCommandEncoder,
    } as unknown as FrameContext;
    pass.encode(badEncoderCtx);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCount).toBe(0);

    // Standalone applies 5-arg viewport, attaches depthReadOnly: true, and clears views even when end() throws.
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const viewports: number[][] = [];
    const boundPipes: unknown[] = [];
    const throwCtx = {
      ...missingColorCtx,
      colorView: { id: 'c' } as unknown as GPUTextureView,
      depthView: { id: 'd' } as unknown as GPUTextureView,
      targets: { internalWidth: 960, internalHeight: 540 },
      encoder: {
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          capturedDesc = desc;
          return {
            setViewport: (...args: number[]) => viewports.push(args),
            setScissorRect: () => {},
            setPipeline: (p: unknown) => boundPipes.push(p),
            setBindGroup: () => {},
            draw: () => {},
            end: () => {
              throw new Error('simulated nc end throw');
            },
          } as unknown as GPURenderPassEncoder;
        },
      } as unknown as GPUCommandEncoder,
    } as unknown as FrameContext;

    expect(() => pass.encode(throwCtx)).toThrow(/simulated nc end throw/);
    expect(writeCount).toBe(1);
    expect(viewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect((boundPipes[0] as { label?: string } | undefined)?.label).toContain('ro-depth');
    expect(capturedDesc?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(capturedDesc?.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
  });

  it('handles overflow-safe ts0 wrap, mixed-case wrecked, coalesced without standalone encoder, 0-byte uniform dedup, and async-to-sync + shader-f16 fallback', async () => {
    const ring = openRing();
    const wrapped = wrapNacreousCloudsAbsS({ ts0: 1e305, s: 88.5 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapNacreousCloudsAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

    const scratch = createNacreousCloudsScratch();
    const out = new Float32Array(NACREOUS_CLOUDS_UNIFORM_FLOATS);
    expect(
      packNacreousCloudsInto(
        { ...ring, condition: '  WRecked ' } as unknown as RingSpec,
        baseView(),
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.04, sunAzRad: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    const shaderLabels: string[] = [];
    let writeCount = 0;
    let syncAttempts = 0;
    const fbDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: (desc: { label?: string }) => {
        shaderLabels.push(desc.label ?? '');
        return {} as GPUShaderModule;
      },
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipelineAsync: async () => {
        throw new Error('async failed');
      },
      createRenderPipeline: () => {
        syncAttempts += 1;
        if (syncAttempts === 1) throw new Error('f16 rejected');
        return {} as GPURenderPipeline;
      },
      createBuffer: () => ({ destroy: () => {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer: () => {
          writeCount += 1;
        },
      },
    } as unknown as GPUDevice;

    const pass = createNacreousCloudsPass({ reducedMotion: true });
    await pass.init(fbDevice, ring);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(false);
    expect(shaderLabels).toEqual(['nacreous-clouds.f16', 'nacreous-clouds']);

    pass.setDebugOverride({ sunElevRad: 0.04, sunAzRad: 0 });
    const coalescedA = makeMockCtx(ring, baseView({ timeS: 10 }), { sharedMode: 'readonly-depth' });
    (coalescedA.ctx as { encoder: unknown }).encoder = undefined;
    (coalescedA.ctx as { colorView: unknown }).colorView = undefined;
    pass.encode(coalescedA.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(NACREOUS_CLOUDS_UNIFORM_BYTES);
    expect(writeCount).toBe(1);

    const coalescedB = makeMockCtx(ring, baseView({ timeS: 600 }), {
      sharedMode: 'readonly-depth',
    });
    (coalescedB.ctx as { encoder: unknown }).encoder = undefined;
    (coalescedB.ctx as { colorView: unknown }).colorView = undefined;
    pass.encode(coalescedB.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCount).toBe(1);
    pass.destroy();
  });
});
