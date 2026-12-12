import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { createZodiacalBandScratch, packZodiacalBandInto, wrapZodiacalBandAbsS } from './model.ts';
import * as localPassModule from './pass.ts';
import {
  createZodiacalBandPass,
  flag,
  ZODIACAL_BAND_PASS_ORDER,
  ZODIACAL_BAND_SHADER_F16_WGSL,
  ZODIACAL_BAND_SHADER_WGSL,
} from './pass.ts';
import { ZODIACAL_BAND_MAX_HDR, ZODIACAL_BAND_UNIFORM_FLOATS } from './types.ts';

function openNightRing(overrides: Partial<RingSpec> = {}): RingSpec {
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
    pitch: 0.35,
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

  const mockPipeline = { label: 'zodiacal-band-pipe' } as unknown as GPURenderPipeline;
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
    missingFrameUniforms?: boolean;
    throwOnStandaloneDraw?: boolean;
  } = {},
) {
  let standaloneDraws = 0;
  let standaloneEnds = 0;
  let sharedDraws = 0;
  let viewportArgs: number[] | null = null;
  let standaloneViewportArgs: number[] | null = null;
  let standaloneScissorArgs: number[] | null = null;

  const standaloneEncoder = {
    setViewport(x: number, y: number, w: number, h: number) {
      standaloneViewportArgs = [x, y, w, h];
    },
    setScissorRect(x: number, y: number, w: number, h: number) {
      standaloneScissorArgs = [x, y, w, h];
    },
    setPipeline() {},
    setBindGroup() {},
    draw() {
      standaloneDraws++;
      if (extra.throwOnStandaloneDraw) throw new Error('synthetic draw failure');
    },
    end() {
      standaloneEnds++;
    },
  };

  const sharedEncoder = {
    setViewport(x: number, y: number, w: number, h: number) {
      viewportArgs = [x, y, w, h];
    },
    setScissorRect() {},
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
    frameUniforms: extra.missingFrameUniforms
      ? undefined
      : ({ id: 'frame-u' } as unknown as GPUBuffer),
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
    stats: () => ({
      standaloneDraws,
      standaloneEnds,
      sharedDraws,
      viewportArgs,
      standaloneViewportArgs,
      standaloneScissorArgs,
    }),
  };
}

describe('ZodiacalBandPass (Node unit & contract tests)', () => {
  it('auto-discovers cleanly behind ?flags=zodiacal-band at unused order 362', () => {
    expect(flag).toBe('zodiacal-band');
    expect(ZODIACAL_BAND_PASS_ORDER).toBe(362);

    const discovered = [{ id: 'zodiacal-band', module: localPassModule }] satisfies PassEntry[];
    const withoutFlag = enabledPasses(discovered, new Set());
    expect(withoutFlag.some((p) => p.id === 'zodiacal-band')).toBe(false);

    const withFlag = enabledPasses(discovered, new Set(['zodiacal-band']));
    const entry = withFlag.find((p) => p.id === 'zodiacal-band');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('zodiacal-band');
    expect(inst?.order).toBe(362);
  });

  it('fast-skips closed cylinders, wrecked rings, daylight, zero-viewport, and disabled overrides with 0 draws (while remaining active on airless open rings)', () => {
    const scratch = createZodiacalBandScratch();
    const out = new Float32Array(ZODIACAL_BAND_UNIFORM_FLOATS);
    const view = baseView();
    const nightOvr = { sunElevRad: -0.25, sunAzRad: 0 };

    expect(
      packZodiacalBandInto(
        cylinderRing(),
        view,
        0,
        1920,
        1080,
        false,
        nightOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'cylinder' });

    expect(
      packZodiacalBandInto(
        { ...openNightRing(), condition: 'wrecked' } as unknown as RingSpec,
        view,
        0,
        1920,
        1080,
        false,
        nightOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    expect(
      packZodiacalBandInto(
        openNightRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.25, sunAzRad: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'daylight' });

    expect(
      packZodiacalBandInto(openNightRing(), view, 0, 0, 1080, false, nightOvr, scratch, out, false),
    ).toMatchObject({ active: false, reason: 'zero-viewport' });

    expect(
      packZodiacalBandInto(
        openNightRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: -0.25, sunAzRad: 0, strength: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'disabled' });

    // Interplanetary zodiacal dust IS active on airless open rings (and crisper than dense atmosphere!)
    const vac = packZodiacalBandInto(
      openNightRing({ atmosphere: { ...debugRing().atmosphere, density: 0 } }),
      view,
      0,
      1920,
      1080,
      false,
      nightOvr,
      scratch,
      out,
      false,
    );
    expect(vac).toBe(scratch.result);
    const vacActive = vac.active;
    const vacStrength = vac.strength;
    const dense = packZodiacalBandInto(
      openNightRing({ atmosphere: { ...debugRing().atmosphere, density: 1.8 } }),
      view,
      0,
      1920,
      1080,
      false,
      nightOvr,
      scratch,
      out,
      false,
    );
    expect(dense).toBe(scratch.result);
    expect(vacActive).toBe(true);
    expect(dense.active).toBe(true);
    expect(vacStrength).toBeGreaterThan(dense.strength);
  });

  it('activates cleanly at night with orthonormal ecliptic basis, left-handed camera basis, 0.18 HDR cap, and reducedMotion freeze', () => {
    const scratch = createZodiacalBandScratch();
    const out = new Float32Array(ZODIACAL_BAND_UNIFORM_FLOATS);
    const ring = openNightRing();

    const res = packZodiacalBandInto(
      ring,
      baseView({ yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      false,
      { sunElevRad: -0.25, sunAzRad: 0.4, eclipticTiltRad: 0.42 },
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
    expect(out[11]).toBeCloseTo(ZODIACAL_BAND_MAX_HDR, 5);

    // Orthonormal ecliptic basis check: sunDir (12..14), eclipticRight (16..18), eclipticPole (20..22)
    const at = (idx: number): number => out[idx] ?? 0;
    expect(at(12) * at(16) + at(13) * at(17) + at(14) * at(18)).toBeCloseTo(0, 5);
    expect(at(12) * at(20) + at(13) * at(21) + at(14) * at(22)).toBeCloseTo(0, 5);
    expect(at(16) * at(20) + at(17) * at(21) + at(18) * at(22)).toBeCloseTo(0, 5);
    expect(Math.hypot(at(12), at(13), at(14))).toBeCloseTo(1, 5);
    expect(Math.hypot(at(16), at(17), at(18))).toBeCloseTo(1, 5);
    expect(Math.hypot(at(20), at(21), at(22))).toBeCloseTo(1, 5);
    expect(out[19]).toBeCloseTo(42, 5);
    expect(out[26]).toBe(0);

    // reducedMotion freezes animTimeS to exact 0
    const frozen = packZodiacalBandInto(
      ring,
      baseView({ yaw: 0, pitch: 0 }),
      42,
      1920,
      1080,
      true,
      { sunElevRad: -0.25, sunAzRad: 0.4, eclipticTiltRad: 0.42 },
      scratch,
      out,
      false,
    );
    expect(frozen.active).toBe(true);
    expect(out[19]).toBe(0);
    expect(out[26]).toBe(1);
  });

  it('produces valid WGSL for both f32 and shader-f16 with open-sky depth gate and zero forbidden builtins', () => {
    for (const [label, wgsl] of [
      ['f32', ZODIACAL_BAND_SHADER_WGSL],
      ['f16', ZODIACAL_BAND_SHADER_F16_WGSL],
    ] as const) {
      expect(wgsl).toContain('sceneDepth > 1e-6');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      if (label === 'f16') {
        expect(wgsl).toContain('enable f16;');
        expect(wgsl).toContain('alias zb_f = f16;');
      } else {
        expect(wgsl).not.toContain('enable f16;');
        expect(wgsl).toContain('alias zb_f = f32;');
      }
    }
  });

  it('coalesces into depthless and read-only-depth sharedColorPass, falls back on writable depth, and handles dynres + f16 + stale init + destroy', async () => {
    const ring = openNightRing();
    const view = baseView();

    const f16Mock = makeMockDevice({ hasF16: true });
    const pass = createZodiacalBandPass();
    await pass.init(f16Mock.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(f16Mock.shaderLabels).toContain('zodiacal-band.f16');

    pass.setDebugOverride({ sunElevRad: -0.25, sunAzRad: 0 });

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

    const rwDepth = makeMockCtx(ring, view, {
      sharedMode: 'writable-depth',
      internalWidth: 1280,
      internalHeight: 720,
    });
    pass.encode(rwDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(rwDepth.stats().sharedDraws).toBe(0);
    expect(rwDepth.stats().standaloneDraws).toBe(1);
    expect(rwDepth.stats().standaloneEnds).toBe(1);
    expect(rwDepth.stats().standaloneViewportArgs).toEqual([0, 0, 1280, 720]);
    expect(rwDepth.stats().standaloneScissorArgs).toEqual([0, 0, 1280, 720]);

    const throwingStandalone = makeMockCtx(ring, view, {
      sharedMode: 'none',
      throwOnStandaloneDraw: true,
    });
    expect(() => pass.encode(throwingStandalone.ctx)).toThrow('synthetic draw failure');
    expect(throwingStandalone.stats().standaloneEnds).toBe(1);

    const noUniforms = makeMockCtx(ring, view, {
      sharedMode: 'depthless',
      missingFrameUniforms: true,
    });
    pass.encode(noUniforms.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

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
    const pass2 = createZodiacalBandPass();
    const initPromise = pass2.init(deferredMock.device, ring);
    pass2.destroy();
    deferredMock.resolveDeferred();
    await initPromise;
    expect(deferredMock.stats().createBufferCount).toBe(0);
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = openNightRing();
    const view = baseView();
    const scratch = createZodiacalBandScratch();
    const out = new Float32Array(ZODIACAL_BAND_UNIFORM_FLOATS);
    const override = { sunElevRad: -0.25, sunAzRad: 0 };

    const n = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packZodiacalBandInto(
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
      `[zodiacal-band] packZodiacalBandInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame (${perFrameMs.toFixed(5)} ms)`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('compiles ZB_HW_DEPTH Early-Z pipeline, sets 5-arg 640x360 & fallback viewports on standalone, guards missing inputs, and cleans views on throw', async () => {
    expect(ZODIACAL_BAND_SHADER_WGSL).toContain('override ZB_HW_DEPTH: bool = false');
    expect(ZODIACAL_BAND_SHADER_WGSL).toContain('if (!ZB_HW_DEPTH)');
    expect(ZODIACAL_BAND_SHADER_F16_WGSL).toContain('textureDimensions(depthTex, 0)');
    expect(ZODIACAL_BAND_SHADER_F16_WGSL).not.toContain('discard;');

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

    const ring = openNightRing();
    const pass = createZodiacalBandPass();
    await pass.init(dev, ring);
    pass.setDebugOverride({ sunElevRad: -0.25, sunAzRad: 0 });

    expect(bglVis).toEqual([0x3, 0x3, 0x3]);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.vertex.constants).toEqual({ ZB_HW_DEPTH: 0 });
    expect(pipeDescs[0]?.fragment?.constants).toEqual({ ZB_HW_DEPTH: 0 });
    expect(pipeDescs[0]?.depthStencil).toBeUndefined();
    expect(pipeDescs[1]?.vertex.constants).toEqual({ ZB_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.fragment?.constants).toEqual({ ZB_HW_DEPTH: 1 });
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
      'pipe:zodiacal-band (ro-depth)',
      'draw:3,1',
    ]);
    const readPassDesc = () => lastPassDesc as GPURenderPassDescriptor | null;
    const colorAtts = Array.from(readPassDesc()?.colorAttachments ?? []);
    expect(colorAtts[0]?.view).toBeUndefined();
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

  it('hardens wrapZodiacalBandAbsS, trimmed wrecked & numeric seed, hue-preserving HDR WGSL, f16->f32 fallback, and steady-frame upload dedup', async () => {
    const ring = openNightRing();
    const wrappedHuge = wrapZodiacalBandAbsS({ ts0: 1e305, s: -120 }, ring.circumferenceM);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapZodiacalBandAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

    const scratch = createZodiacalBandScratch();
    const out = new Float32Array(ZODIACAL_BAND_UNIFORM_FLOATS);
    expect(
      packZodiacalBandInto(
        { ...ring, condition: '  WRECKED  ' } as unknown as RingSpec,
        baseView(),
        0,
        1920,
        1080,
        false,
        { sunElevRad: -0.25, sunAzRad: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    const numSeedRes = packZodiacalBandInto(
      { ...ring, seed: 424242 as unknown as bigint },
      baseView(),
      -15,
      1920,
      1080,
      false,
      { sunElevRad: -0.25, sunAzRad: 0 },
      scratch,
      out,
      false,
    );
    expect(numSeedRes.active).toBe(true);
    expect(out[19]).toBeGreaterThanOrEqual(0);
    expect(out[19]).toBeLessThan(3600);

    for (const wgsl of [ZODIACAL_BAND_SHADER_WGSL, ZODIACAL_BAND_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('clampZodiacalBandHdr(');
      expect(wgsl).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(wgsl).not.toMatch(/\bnormalize\s*\(/);
      expect(wgsl).not.toMatch(/\bdiscard\b/);
    }

    let writeCalls = 0;
    let shaderAttempts = 0;
    const fallbackDevice = {
      features: new Set(['shader-f16']),
      createShaderModule(desc: { code: string }) {
        shaderAttempts++;
        if (desc.code.includes('enable f16;')) {
          throw new Error('synthetic f16 compile error');
        }
        return {} as GPUShaderModule;
      },
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
      createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
      createBindGroup: () => ({}) as GPUBindGroup,
      queue: {
        writeBuffer() {
          writeCalls++;
        },
      },
    } as unknown as GPUDevice;

    const pass = createZodiacalBandPass();
    await pass.init(fallbackDevice, ring);
    expect(shaderAttempts).toBe(2);
    expect(pass.usingF16).toBe(false);
    pass.setDebugOverride({ sunElevRad: -0.25, sunAzRad: 0, timeS: 10 });

    const steady = makeMockCtx(ring, baseView(), { sharedMode: 'readonly-depth' });
    pass.encode(steady.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    const writesAfterFirst = writeCalls;

    pass.encode(steady.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(writesAfterFirst);

    pass.destroy();
  });
});
