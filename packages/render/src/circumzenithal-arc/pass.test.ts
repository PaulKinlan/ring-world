import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  computeCircumzenithalElevDeg,
  createCircumzenithalArcScratch,
  packCircumzenithalArcInto,
  wrapCircumzenithalArcAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  CIRCUMZENITHAL_ARC_PASS_ORDER,
  CIRCUMZENITHAL_ARC_SHADER_F16_WGSL,
  CIRCUMZENITHAL_ARC_SHADER_WGSL,
  CIRCUMZENITHAL_ARC_VERTEX_COUNT,
  createCircumzenithalArcPass,
  flag,
} from './pass.ts';
import {
  CIRCUMZENITHAL_ARC_MAX_HDR,
  CIRCUMZENITHAL_ARC_UNIFORM_BYTES,
  CIRCUMZENITHAL_ARC_UNIFORM_FLOATS,
} from './types.ts';

function openDayRing(overrides: Partial<RingSpec> = {}): RingSpec {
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
    h: 150,
    yaw: 0,
    pitch: 1.18,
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

  const mockPipeline = { label: 'circumzenithal-arc-pipe' } as unknown as GPURenderPipeline;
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

describe('CircumzenithalArcPass (Node unit & contract tests)', () => {
  it('auto-discovers cleanly behind ?flags=circumzenithal-arc at unused order 364', () => {
    expect(flag).toBe('circumzenithal-arc');
    expect(CIRCUMZENITHAL_ARC_PASS_ORDER).toBe(364);

    const discovered = [
      { id: 'circumzenithal-arc', module: localPassModule },
    ] satisfies PassEntry[];
    const withoutFlag = enabledPasses(discovered, new Set());
    expect(withoutFlag.some((p) => p.id === 'circumzenithal-arc')).toBe(false);

    const withFlag = enabledPasses(discovered, new Set(['circumzenithal-arc']));
    const entry = withFlag.find((p) => p.id === 'circumzenithal-arc');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('circumzenithal-arc');
    expect(inst?.order).toBe(364);
  });

  it('fast-skips cylinders, vacuum, wrecked, low-sun, high-sun, away-from-zenith, zero-viewport, and disabled overrides with 0 draws', () => {
    const scratch = createCircumzenithalArcScratch();
    const out = new Float32Array(CIRCUMZENITHAL_ARC_UNIFORM_FLOATS);
    const view = baseView();
    const peakOvr = { sunElevRad: 0.384, sunAzRad: 0 };

    expect(
      packCircumzenithalArcInto(
        cylinderRing(),
        view,
        0,
        1920,
        1080,
        false,
        peakOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'cylinder' });

    expect(
      packCircumzenithalArcInto(
        openDayRing({ atmosphere: { ...debugRing().atmosphere, density: 0.01 } }),
        view,
        0,
        1920,
        1080,
        false,
        peakOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'vacuum' });

    expect(
      packCircumzenithalArcInto(
        { ...openDayRing(), condition: 'wrecked' } as unknown as RingSpec,
        view,
        0,
        1920,
        1080,
        false,
        peakOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    expect(
      packCircumzenithalArcInto(
        openDayRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.05, sunAzRad: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'low-sun' });

    expect(
      packCircumzenithalArcInto(
        openDayRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.6, sunAzRad: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'high-sun' });

    // Looking downward / level with narrow FOV cannot reach upper zenith vault -> 0-draw skip
    expect(
      packCircumzenithalArcInto(
        openDayRing(),
        baseView({ pitch: -0.2, fovRad: 0.8 }),
        0,
        1920,
        1080,
        false,
        peakOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'away-from-zenith' });

    expect(
      packCircumzenithalArcInto(
        openDayRing(),
        view,
        0,
        0,
        1080,
        false,
        peakOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'zero-viewport' });

    expect(
      packCircumzenithalArcInto(
        openDayRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.384, sunAzRad: 0, strength: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'disabled' });
  });

  it('computes exact Snell-law CZA elevation, left-handed Arcward camera basis, 0.28 HDR cap, and reducedMotion freeze', () => {
    // At sunElev = 22° (0.384 rad): CZA sits near ~68.2°; rises tighter toward zenith as sun rises!
    const lowSunCza = computeCircumzenithalElevDeg(0.18);
    const midSunCza = computeCircumzenithalElevDeg(0.384);
    const highSunCza = computeCircumzenithalElevDeg(0.52);
    expect(midSunCza).toBeGreaterThan(66);
    expect(midSunCza).toBeLessThan(70);
    expect(highSunCza).toBeGreaterThan(midSunCza);
    expect(midSunCza).toBeGreaterThan(lowSunCza);

    const scratch = createCircumzenithalArcScratch();
    const out = new Float32Array(CIRCUMZENITHAL_ARC_UNIFORM_FLOATS);
    const ring = openDayRing();

    const res = packCircumzenithalArcInto(
      ring,
      baseView({ yaw: 0, pitch: 1.18 }),
      42,
      1920,
      1080,
      false,
      { sunElevRad: 0.384, sunAzRad: 0 },
      scratch,
      out,
      false,
    );
    expect(res.active).toBe(true);
    expect(res.reason).toBe('active');
    expect(res.strength).toBeGreaterThan(0.8);
    expect(res.czaElevDeg).toBeCloseTo(midSunCza, 4);
    // Left-handed Arcward right vector at yaw=0: (0, 1, 0)
    expect(out[4]).toBeCloseTo(0, 5);
    expect(out[5]).toBeCloseTo(1, 5);
    expect(out[6]).toBeCloseTo(0, 5);
    expect(out[11]).toBeCloseTo(CIRCUMZENITHAL_ARC_MAX_HDR, 5);
    expect(out[16]).toBeCloseTo(42, 5);
    expect(out[18]).toBe(0);

    // reducedMotion freezes animTimeS to exact 0
    const frozen = packCircumzenithalArcInto(
      ring,
      baseView({ yaw: 0, pitch: 1.18 }),
      42,
      1920,
      1080,
      true,
      { sunElevRad: 0.384, sunAzRad: 0 },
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
      ['f32', CIRCUMZENITHAL_ARC_SHADER_WGSL],
      ['f16', CIRCUMZENITHAL_ARC_SHADER_F16_WGSL],
    ] as const) {
      expect(wgsl).toContain('sceneDepth > 1e-6');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      if (label === 'f16') {
        expect(wgsl).toContain('enable f16;');
        expect(wgsl).toContain('alias cza_f = f16;');
      } else {
        expect(wgsl).not.toContain('enable f16;');
        expect(wgsl).toContain('alias cza_f = f32;');
      }
    }
  });

  it('coalesces into depthless and read-only-depth sharedColorPass, falls back on writable depth, and handles dynres + f16 + stale init + destroy', async () => {
    const ring = openDayRing();
    const view = baseView();

    const f16Mock = makeMockDevice({ hasF16: true });
    const pass = createCircumzenithalArcPass();
    await pass.init(f16Mock.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(f16Mock.shaderLabels).toContain('circumzenithal-arc.f16');

    pass.setDebugOverride({ sunElevRad: 0.384, sunAzRad: 0 });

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
    const pass2 = createCircumzenithalArcPass();
    const initPromise = pass2.init(deferredMock.device, ring);
    pass2.destroy();
    deferredMock.resolveDeferred();
    await initPromise;
    expect(deferredMock.stats().createBufferCount).toBe(0);
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = openDayRing();
    const view = baseView();
    const scratch = createCircumzenithalArcScratch();
    const out = new Float32Array(CIRCUMZENITHAL_ARC_UNIFORM_FLOATS);
    const override = { sunElevRad: 0.384, sunAzRad: 0 };

    const n = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packCircumzenithalArcInto(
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
      `[circumzenithal-arc] packCircumzenithalArcInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame (${perFrameMs.toFixed(5)} ms)`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('compiles CZA_HW_DEPTH Early-Z ribbon pipeline, sets 5-arg 640x360 & fallback viewports on standalone, guards missing inputs, and cleans views on throw', async () => {
    expect(CIRCUMZENITHAL_ARC_VERTEX_COUNT).toBe(96);
    expect(CIRCUMZENITHAL_ARC_SHADER_WGSL).toContain('override CZA_HW_DEPTH: bool = false');
    expect(CIRCUMZENITHAL_ARC_SHADER_WGSL).toContain('if (!CZA_HW_DEPTH)');
    expect(CIRCUMZENITHAL_ARC_SHADER_F16_WGSL).toContain('textureDimensions(depthTex, 0)');
    expect(CIRCUMZENITHAL_ARC_SHADER_F16_WGSL).not.toContain('discard;');

    const bglVis: number[] = [];
    const pipeDescs: GPURenderPipelineDescriptor[] = [];
    let throwInEnd = false;
    let lastPassDesc: GPURenderPassDescriptor | null = null;
    const saCalls: string[] = [];

    const dev = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}) as GPUShaderModule,
      createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
        for (const entry of desc.entries) bglVis.push(entry.visibility);
        return {} as GPUBindGroupLayout;
      },
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        pipeDescs.push(desc);
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: { writeBuffer() {} },
    } as unknown as GPUDevice;

    const ring = openDayRing();
    const pass = createCircumzenithalArcPass();
    await pass.init(dev, ring);
    pass.setDebugOverride({ sunElevRad: 0.384, sunAzRad: 0 });

    expect(bglVis).toEqual([0x3, 0x3, 0x3]);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.vertex.constants).toEqual({ CZA_HW_DEPTH: 0 });
    expect(pipeDescs[0]?.fragment?.constants).toEqual({ CZA_HW_DEPTH: 0 });
    expect(pipeDescs[0]?.depthStencil).toBeUndefined();
    expect(pipeDescs[1]?.vertex.constants).toEqual({ CZA_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.fragment?.constants).toEqual({ CZA_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.depthStencil).toMatchObject({
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });

    const mkSaCtx = (opts: { iw?: number; ih?: number; badEnc?: boolean; noFu?: boolean } = {}) =>
      ({
        ring,
        view: baseView(),
        timeS: 0,
        width: 1280,
        height: 720,
        frameUniforms: opts.noFu ? undefined : ({} as GPUBuffer),
        colorView: { id: 'c' } as unknown as GPUTextureView,
        depthView: { id: 'd' } as unknown as GPUTextureView,
        targets:
          opts.iw !== undefined || opts.ih !== undefined
            ? { internalWidth: opts.iw, internalHeight: opts.ih }
            : undefined,
        encoder: (opts.badEnc
          ? {}
          : {
              beginRenderPass(desc: GPURenderPassDescriptor) {
                lastPassDesc = desc;
                return {
                  setViewport(x: number, y: number, w: number, h: number, mn: number, mx: number) {
                    saCalls.push(`vp:${x},${y},${w},${h},${mn},${mx}`);
                  },
                  setScissorRect(x: number, y: number, w: number, h: number) {
                    saCalls.push(`sc:${x},${y},${w},${h}`);
                  },
                  setPipeline(p: GPURenderPipeline) {
                    saCalls.push(`pipe:${p.label}`);
                  },
                  setBindGroup() {},
                  draw(vc: number, ic: number) {
                    saCalls.push(`draw:${vc},${ic}`);
                  },
                  end() {
                    if (throwInEnd) throw new Error('boom');
                  },
                };
              },
            }) as unknown as GPUCommandEncoder,
      }) as unknown as FrameContext;

    pass.encode(mkSaCtx({ noFu: true }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.encode(mkSaCtx({ badEnc: true }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.encode(mkSaCtx({ iw: 640, ih: 360 }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(saCalls).toEqual([
      'vp:0,0,640,360,0,1',
      'sc:0,0,640,360',
      'pipe:circumzenithal-arc (ro-depth)',
      'draw:96,1',
    ]);
    const readPassDesc = () => lastPassDesc as GPURenderPassDescriptor | null;
    expect(Array.from(readPassDesc()?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(readPassDesc()?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(readPassDesc()?.depthStencilAttachment?.view).toBeUndefined();

    saCalls.length = 0;
    pass.encode(mkSaCtx({ iw: Number.NaN, ih: 0 }));
    expect(saCalls.slice(0, 2)).toEqual(['vp:0,0,1280,720,0,1', 'sc:0,0,1280,720']);

    throwInEnd = true;
    expect(() => pass.encode(mkSaCtx({ iw: 640, ih: 360 }))).toThrow('boom');
    expect(Array.from(readPassDesc()?.colorAttachments ?? [])[0]?.view).toBeUndefined();
    expect(readPassDesc()?.depthStencilAttachment?.view).toBeUndefined();
  });

  it('enforces hue-preserving Metal-3 WGSL, overflow-safe wrap, zero-alloc scratch reuse, f16->f32 fallback & 0-byte uniform dedup', async () => {
    for (const src of [CIRCUMZENITHAL_ARC_SHADER_WGSL, CIRCUMZENITHAL_ARC_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bdiscard\b/i);
      expect(src).toContain('clampCircumzenithalArcHdr');
      expect(src).not.toContain('vec4<f32>(2.0, 2.0, 2.0, 1.0)');
    }

    const ring = openDayRing();
    const wrapped = wrapCircumzenithalArcAbsS({ ts0: 1e305, s: 19 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);

    const scratch = createCircumzenithalArcScratch();
    const out = new Float32Array(CIRCUMZENITHAL_ARC_UNIFORM_FLOATS);
    const res = packCircumzenithalArcInto(
      ring,
      baseView(),
      10,
      1920,
      1080,
      true,
      { sunElevRad: 0.384, sunAzRad: 0 },
      scratch,
      out,
      false,
    );
    expect(res).toBe(scratch.result);
    expect(res.active).toBe(true);

    // f16 -> f32 compile fallback + 0-byte uniform dedup under reducedMotion.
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

    const pass = createCircumzenithalArcPass({ reducedMotion: true });
    await pass.init(fbDevice, ring);
    expect(pass.usingF16).toBe(false);
    pass.setDebugOverride({ sunElevRad: 0.384, sunAzRad: 0 });

    const c1 = makeMockCtx(ring, baseView({ timeS: 10 }), { sharedMode: 'depthless' });
    pass.encode(c1.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(CIRCUMZENITHAL_ARC_UNIFORM_BYTES);
    expect(writeCalls).toBe(1);

    const c2 = makeMockCtx(ring, baseView({ timeS: 70 }), { sharedMode: 'depthless' });
    pass.encode(c2.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(1);
    pass.destroy();
  });
});
