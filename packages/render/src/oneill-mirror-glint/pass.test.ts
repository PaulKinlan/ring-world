import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createOneillMirrorGlintScratch,
  oneillMirrorGlintBandPairCount,
  oneillMirrorWindowMask,
  packOneillMirrorGlintInto,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  createOneillMirrorGlintPass,
  flag,
  ONEILL_MIRROR_GLINT_PASS_ORDER,
  ONEILL_MIRROR_GLINT_SHADER_F16_WGSL,
  ONEILL_MIRROR_GLINT_SHADER_WGSL,
} from './pass.ts';
import {
  ONEILL_MIRROR_GLINT_MAX_HDR,
  ONEILL_MIRROR_GLINT_UNIFORM_BYTES,
  ONEILL_MIRROR_GLINT_UNIFORM_FLOATS,
} from './types.ts';

function islandThreeRing(bands: 1 | 3 | 6, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
    ...overrides,
  };
}

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 20_480 / 12,
    u: 0,
    h: 40,
    yaw: 0,
    pitch: Math.PI / 6,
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
  const bglEntries: GPUBindGroupLayoutEntry[][] = [];
  const pipelineDescs: GPURenderPipelineDescriptor[] = [];

  const mockPipeline = { label: 'oneill-mirror-glint-pipe' } as unknown as GPURenderPipeline;
  const mockDevice = {
    features: new Set(opts.hasF16 ? ['shader-f16'] : []),
    createShaderModule(desc: { label?: string; code: string }) {
      shaderLabels.push(desc.label ?? '');
      return { code: desc.code } as unknown as GPUShaderModule;
    },
    createBindGroupLayout(desc: GPUBindGroupLayoutDescriptor) {
      bglEntries.push(Array.from(desc.entries));
      return {} as unknown as GPUBindGroupLayout;
    },
    createPipelineLayout() {
      return {} as unknown as GPUPipelineLayout;
    },
    createRenderPipelineAsync(desc: GPURenderPipelineDescriptor) {
      pipelineDescs.push(desc);
      if (opts.deferPipeline) {
        return new Promise<GPURenderPipeline>((res) => {
          pendingResolvers.push(res);
        });
      }
      return Promise.resolve({
        label: desc.label ?? 'oneill-mirror-glint-pipe',
      } as unknown as GPURenderPipeline);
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
    bglEntries,
    pipelineDescs,
    resolveDeferred: () => {
      for (const res of pendingResolvers.splice(0)) res(mockPipeline);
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
  let standaloneViewportArgs: number[] | null = null;
  let standaloneScissorArgs: number[] | null = null;
  const sharedPipelines: string[] = [];
  const standalonePipelines: string[] = [];
  const standalonePassRefs: GPURenderPassDescriptor[] = [];
  const standaloneDepthReadOnly: Array<boolean | undefined> = [];

  const standaloneEncoder = {
    setViewport(x: number, y: number, w: number, h: number) {
      standaloneViewportArgs = [x, y, w, h];
    },
    setScissorRect(x: number, y: number, w: number, h: number) {
      standaloneScissorArgs = [x, y, w, h];
    },
    setPipeline(p: GPURenderPipeline) {
      standalonePipelines.push(p.label ?? '');
    },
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
    setScissorRect() {},
    setPipeline(p: GPURenderPipeline) {
      sharedPipelines.push(p.label ?? '');
    },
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
      beginRenderPass(desc: GPURenderPassDescriptor) {
        standalonePassRefs.push(desc);
        standaloneDepthReadOnly.push(desc.depthStencilAttachment?.depthReadOnly);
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
    stats: () => ({
      standaloneDraws,
      sharedDraws,
      viewportArgs,
      standaloneViewportArgs,
      standaloneScissorArgs,
      sharedPipelines,
      standalonePipelines,
      standalonePassRefs,
      standaloneDepthReadOnly,
    }),
  };
}

describe('OneillMirrorGlintPass (Node unit & contract tests)', () => {
  it('auto-discovers cleanly behind ?flags=oneill-mirror-glint at unused order 371', () => {
    expect(flag).toBe('oneill-mirror-glint');
    expect(ONEILL_MIRROR_GLINT_PASS_ORDER).toBe(371);

    const discovered = [
      { id: 'oneill-mirror-glint', module: localPassModule },
    ] satisfies PassEntry[];
    const withoutFlag = enabledPasses(discovered, new Set());
    expect(withoutFlag.some((p) => p.id === 'oneill-mirror-glint')).toBe(false);

    const withFlag = enabledPasses(discovered, new Set(['oneill-mirror-glint']));
    const entry = withFlag.find((p) => p.id === 'oneill-mirror-glint');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('oneill-mirror-glint');
    expect(inst?.order).toBe(371);
  });

  it('fast-skips open rings, Option A solid cylinders, wrecked, night, zero-viewport, and disabled overrides with 0 draws', () => {
    const scratch = createOneillMirrorGlintScratch();
    const out = new Float32Array(ONEILL_MIRROR_GLINT_UNIFORM_FLOATS);
    const view = baseView();
    const dayOvr = { sunElevRad: 0.45 };

    expect(
      packOneillMirrorGlintInto(
        debugRing(),
        view,
        0,
        1920,
        1080,
        false,
        dayOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'open-ring' });

    expect(
      packOneillMirrorGlintInto(
        islandThreeRing(1),
        view,
        0,
        1920,
        1080,
        false,
        dayOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'option-a' });

    expect(
      packOneillMirrorGlintInto(
        { ...islandThreeRing(6), condition: 'wrecked' } as unknown as RingSpec,
        view,
        0,
        1920,
        1080,
        false,
        dayOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    expect(
      packOneillMirrorGlintInto(
        islandThreeRing(6),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.01 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'night' });

    expect(
      packOneillMirrorGlintInto(
        islandThreeRing(6),
        view,
        0,
        0,
        1080,
        false,
        dayOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'zero-viewport' });

    expect(
      packOneillMirrorGlintInto(
        islandThreeRing(6),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.45, strength: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'disabled' });
  });

  it('normalizes both even (6) and odd (3) Option B bands to 3L+3W and masks land strips strictly to 0', () => {
    const scratch = createOneillMirrorGlintScratch();
    const out6 = new Float32Array(ONEILL_MIRROR_GLINT_UNIFORM_FLOATS);
    const out3 = new Float32Array(ONEILL_MIRROR_GLINT_UNIFORM_FLOATS);

    const res6 = packOneillMirrorGlintInto(
      islandThreeRing(6),
      baseView({ yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      false,
      { sunElevRad: 0.45 },
      scratch,
      out6,
      false,
    );
    const res3 = packOneillMirrorGlintInto(
      islandThreeRing(3),
      baseView({ yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      true,
      { sunElevRad: 0.45 },
      scratch,
      out3,
      false,
    );
    expect(res6.active).toBe(true);
    expect(res6.bandPairs).toBe(3);
    expect(res3.active).toBe(true);
    expect(res3.bandPairs).toBe(3);
    // Zero-allocation scratch result reuse across frames (#3023).
    expect(res6).toBe(res3);
    expect(res6).toBe(scratch.result);

    // Left-handed Arcward camera basis at yaw=0, pitch=0: fwd=(1,0,0), right=(0,1,0), up=(0,0,1)
    expect(out6[0]).toBeCloseTo(1, 5);
    expect(out6[4]).toBeCloseTo(0, 5);
    expect(out6[5]).toBeCloseTo(1, 5);
    expect(out6[10]).toBeCloseTo(1, 5);
    expect(out6[11]).toBeCloseTo(ONEILL_MIRROR_GLINT_MAX_HDR, 5);
    expect(out6[28]).toBeCloseTo(42, 5);
    expect(out6[30]).toBe(0);
    // reducedMotion freezes animTimeS to exact 0
    expect(out3[28]).toBe(0);
    expect(out3[30]).toBe(1);

    // Pure Option B window mask: exact 0 across all land strips (sNorm = 1/12, 5/12, 9/12),
    // exact 1 inside glass window strip centers (sNorm = 3/12, 7/12, 11/12)
    for (const sLand of [0.02, 1 / 12, 0.14, 5 / 12, 9 / 12]) {
      expect(oneillMirrorWindowMask(sLand, 3)).toBe(0);
    }
    for (const sWin of [3 / 12, 7 / 12, 11 / 12]) {
      expect(oneillMirrorWindowMask(sWin, 3)).toBeCloseTo(1, 5);
    }
  });

  it('produces valid WGSL for both f32 and shader-f16 with Option B window mask, open-sky depth gate, and zero forbidden builtins', () => {
    for (const [label, wgsl] of [
      ['f32', ONEILL_MIRROR_GLINT_SHADER_WGSL],
      ['f16', ONEILL_MIRROR_GLINT_SHADER_F16_WGSL],
    ] as const) {
      expect(wgsl).toContain('override MG_HW_DEPTH: bool = false;');
      expect(wgsl).toContain('fn mgWindowMask(');
      expect(wgsl).toContain('fn mgCylinderHit(');
      expect(wgsl).toContain('if (!MG_HW_DEPTH)');
      expect(wgsl).toContain('sceneDepth > 1e-6');
      expect(wgsl).toContain('exp2(');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      if (label === 'f16') {
        expect(wgsl).toContain('enable f16;');
        expect(wgsl).toContain('alias mg_f = f16;');
      } else {
        expect(wgsl).not.toContain('enable f16;');
        expect(wgsl).toContain('alias mg_f = f32;');
      }
    }
  });

  it('coalesces into depthless and read-only-depth sharedColorPass, falls back on writable depth, and handles dynres + f16 + stale init + destroy', async () => {
    const ring = islandThreeRing(6);
    const view = baseView();

    const f16Mock = makeMockDevice({ hasF16: true });
    const pass = createOneillMirrorGlintPass();
    await pass.init(f16Mock.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(f16Mock.shaderLabels).toContain('oneill-mirror-glint.f16');
    expect(f16Mock.bglEntries[0]?.[1]?.visibility).toBe(0x3);
    expect(f16Mock.bglEntries[0]?.[2]?.visibility).toBe(0x3);
    expect(f16Mock.pipelineDescs).toHaveLength(2);
    expect(f16Mock.pipelineDescs[0]?.vertex.constants).toEqual({ MG_HW_DEPTH: 0 });
    expect(f16Mock.pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(f16Mock.pipelineDescs[1]?.vertex.constants).toEqual({ MG_HW_DEPTH: 1 });
    expect(f16Mock.pipelineDescs[1]?.depthStencil).toEqual({
      format: 'depth32float',
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });

    pass.setDebugOverride({ sunElevRad: 0.45 });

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
    expect(depthless.stats().sharedPipelines).toEqual(['oneill-mirror-glint']);

    const roDepth = makeMockCtx(ring, view, { sharedMode: 'readonly-depth' });
    pass.encode(roDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(roDepth.stats().sharedDraws).toBe(1);
    expect(roDepth.stats().sharedPipelines).toEqual(['oneill-mirror-glint (ro-depth)']);

    const rwDepth = makeMockCtx(ring, view, {
      sharedMode: 'writable-depth',
      internalWidth: 640,
      internalHeight: 360,
    });
    pass.encode(rwDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(rwDepth.stats().sharedDraws).toBe(0);
    expect(rwDepth.stats().standaloneDraws).toBe(1);
    expect(rwDepth.stats().standaloneViewportArgs).toEqual([0, 0, 640, 360]);
    expect(rwDepth.stats().standaloneScissorArgs).toEqual([0, 0, 640, 360]);
    expect(rwDepth.stats().standalonePipelines).toEqual(['oneill-mirror-glint (ro-depth)']);
    expect(rwDepth.stats().standaloneDepthReadOnly).toEqual([true]);
    const stDesc = rwDepth.stats().standalonePassRefs[0];
    expect(Array.from(stDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(stDesc?.depthStencilAttachment?.view).toBeUndefined();

    // Missing beginRenderPass returns cleanly without throwing.
    const noBegin = makeMockCtx(ring, view, { sharedMode: 'none' });
    pass.encode({ ...noBegin.ctx, encoder: {} as GPUCommandEncoder });
    expect(pass.lastDrawCalls).toBe(0);

    // Missing frameUniforms returns cleanly without throwing (#3023).
    pass.encode({ ...depthless.ctx, frameUniforms: undefined as unknown as GPUBuffer });
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // Option A solid cylinder -> 0 draws
    const optACtx = makeMockCtx(islandThreeRing(1), view, { sharedMode: 'depthless' });
    pass.encode(optACtx.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('option-a');
    expect(optACtx.stats().sharedDraws).toBe(0);

    pass.destroy();
    expect(f16Mock.stats().destroyBufferCount).toBe(1);
    pass.encode(depthless.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const deferredMock = makeMockDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createOneillMirrorGlintPass();
    const initPromise = pass2.init(deferredMock.device, ring);
    pass2.destroy();
    deferredMock.resolveDeferred();
    await initPromise;
    expect(deferredMock.stats().createBufferCount).toBe(0);
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = islandThreeRing(6);
    const view = baseView();
    const scratch = createOneillMirrorGlintScratch();
    const out = new Float32Array(ONEILL_MIRROR_GLINT_UNIFORM_FLOATS);
    const override = { sunElevRad: 0.45 };

    const n = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packOneillMirrorGlintInto(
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
      `[oneill-mirror-glint] packOneillMirrorGlintInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame (${perFrameMs.toFixed(5)} ms)`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('activates defaulted Option B 3L+3W, uses f32 NaN-safe HDR cap, coalesces without standalone views, and uploads 0 B on steady-state reducedMotion', async () => {
    const baseOptB = islandThreeRing(6);
    const defaultedOptB = {
      ...baseOptB,
      ends: 'caps' as const,
      generator: ' ONEILL-BANDED-V1 ',
      bands: undefined,
    } as unknown as RingSpec;
    const nanBandsOptB = { ...defaultedOptB, bands: Number.NaN } as unknown as RingSpec;
    const explicitOptA = { ...defaultedOptB, bands: 1 } as unknown as RingSpec;

    expect(oneillMirrorGlintBandPairCount(defaultedOptB)).toBe(3);
    expect(oneillMirrorGlintBandPairCount(nanBandsOptB)).toBe(3);
    expect(oneillMirrorGlintBandPairCount(explicitOptA)).toBe(0);
    expect(oneillMirrorGlintBandPairCount(debugRing())).toBe(0);

    const scratch = createOneillMirrorGlintScratch();
    const out = new Float32Array(ONEILL_MIRROR_GLINT_UNIFORM_FLOATS);
    const packed = packOneillMirrorGlintInto(
      defaultedOptB,
      baseView(),
      42,
      1920,
      1080,
      false,
      { sunElevRad: 0.45 },
      scratch,
      out,
      false,
    );
    expect(packed.active).toBe(true);
    expect(packed.bandPairs).toBe(3);

    for (const src of [ONEILL_MIRROR_GLINT_SHADER_WGSL, ONEILL_MIRROR_GLINT_SHADER_F16_WGSL]) {
      expect(src).toContain('fn clampMirrorGlintHdr(');
      expect(src).toContain('let mirrorRgbSafe = clamp(');
      expect(src).toContain('let mullionRgbSafe = clamp(');
    }

    let writeCalls = 0;
    const mock = makeMockDevice({ hasF16: true });
    const origWrite = mock.device.queue.writeBuffer.bind(mock.device.queue);
    mock.device.queue.writeBuffer = (...args: Parameters<GPUQueue['writeBuffer']>) => {
      writeCalls++;
      return origWrite(...args);
    };

    const pass = createOneillMirrorGlintPass({ reducedMotion: true });
    await pass.init(mock.device, defaultedOptB);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(pass.reducedMotion).toBe(true);

    let sharedDraws = 0;
    const sharedEnc = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {
        sharedDraws++;
      },
    } as unknown as GPURenderPassEncoder;

    // Coalesces cleanly into sharedColorPass even when standalone colorView & encoder are omitted!
    const sharedCtx = {
      device: mock.device,
      encoder: undefined as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: baseView(),
      ring: defaultedOptB,
      timeS: 10,
      width: 1280,
      height: 720,
      quality: 'high',
      sharedColorPass: { encoder: sharedEnc, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as FrameContext;

    pass.encode(sharedCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(ONEILL_MIRROR_GLINT_UNIFORM_BYTES);
    expect(writeCalls).toBe(1);

    // Frame 2 under reducedMotion with large advancing timeS draws with 0 bytes uploaded!
    pass.encode({ ...sharedCtx, timeS: 40_000 } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(1);
    expect(sharedDraws).toBe(2);

    // Turning reducedMotion off at daytime immediately resumes uniform upload.
    pass.setReducedMotion(false);
    pass.encode({ ...sharedCtx, timeS: 20 } as unknown as FrameContext);
    expect(pass.lastUploadedBytes).toBe(ONEILL_MIRROR_GLINT_UNIFORM_BYTES);
    expect(writeCalls).toBe(2);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });
});
