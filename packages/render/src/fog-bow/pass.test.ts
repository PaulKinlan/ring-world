import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { createFogBowScratch, packFogBowInto, wrapFogBowAbsS } from './model.ts';
import * as localPassModule from './pass.ts';
import {
  createFogBowPass,
  FOG_BOW_PASS_ORDER,
  FOG_BOW_SHADER_F16_WGSL,
  FOG_BOW_SHADER_WGSL,
  flag,
} from './pass.ts';
import {
  FOG_BOW_MAX_HDR,
  FOG_BOW_MIN_DISTANCE_M,
  FOG_BOW_UNIFORM_BYTES,
  FOG_BOW_UNIFORM_FLOATS,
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

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 500,
    yaw: Math.PI,
    pitch: -0.5,
    fovRad: 1.2,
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

  const mockPipeline = { label: 'fog-bow-pipe' } as unknown as GPURenderPipeline;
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
  let standaloneViewportArgs: number[] | null = null;
  let standaloneScissorArgs: number[] | null = null;
  const standaloneDescs: unknown[] = [];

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
      beginRenderPass(desc: unknown) {
        standaloneDescs.push(desc);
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
      standaloneDescs,
    }),
  };
}

describe('FogBowPass (Node unit & contract tests)', () => {
  it('auto-discovers cleanly behind ?flags=fog-bow at unused order 357', () => {
    expect(flag).toBe('fog-bow');
    expect(FOG_BOW_PASS_ORDER).toBe(357);

    const discovered = [{ id: 'fog-bow', module: localPassModule }] satisfies PassEntry[];
    const withoutFlag = enabledPasses(discovered, new Set());
    expect(withoutFlag.some((p) => p.id === 'fog-bow')).toBe(false);

    const withFlag = enabledPasses(discovered, new Set(['fog-bow']));
    const entry = withFlag.find((p) => p.id === 'fog-bow');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('fog-bow');
    expect(inst?.order).toBe(357);
  });

  it('fast-skips vacuum, wrecked, low-altitude, night, away-from-antisolar, and disabled overrides with 0 draws', () => {
    const scratch = createFogBowScratch();
    const out = new Float32Array(FOG_BOW_UNIFORM_FLOATS);
    const view = baseView();
    const activeOvr = { sunElevRad: 0.5, sunAzRad: 0 };

    expect(
      packFogBowInto(
        openDayRing({ atmosphere: { ...debugRing().atmosphere, density: 0.01 } }),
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
      packFogBowInto(
        { ...openDayRing(), condition: 'wrecked' } as unknown as RingSpec,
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

    // Low altitude (< 120 m) -> 0-draw skip
    expect(
      packFogBowInto(
        openDayRing(),
        baseView({ h: 45 }),
        0,
        1920,
        1080,
        false,
        activeOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'low-altitude' });

    // Night (sunElev <= 0.02 rad) -> 0-draw skip
    expect(
      packFogBowInto(
        openDayRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.01, sunAzRad: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'night' });

    // Looking directly toward the sun (opposite anti-solar point) -> away-from-antisolar 0-draw skip
    expect(
      packFogBowInto(
        openDayRing(),
        baseView({ yaw: 0, pitch: 0.5, fovRad: 1.0 }),
        0,
        1920,
        1080,
        false,
        activeOvr,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'away-from-antisolar' });

    // Disabled override -> 0-draw skip
    expect(
      packFogBowInto(
        openDayRing(),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.5, sunAzRad: 0, strength: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'disabled' });
  });

  it('activates cleanly at high altitude facing anti-solar point with left-handed basis, 80 m floor, 0.24 HDR cap, and reducedMotion freeze', () => {
    const scratch = createFogBowScratch();
    const out = new Float32Array(FOG_BOW_UNIFORM_FLOATS);
    const ring = openDayRing();

    const res = packFogBowInto(
      ring,
      baseView({ yaw: 0, pitch: 0, h: 600 }),
      42,
      1920,
      1080,
      false,
      { sunElevRad: 0.25, sunAzRad: Math.PI },
      scratch,
      out,
      false,
    );
    expect(res).toBe(scratch.result);
    expect(res.active).toBe(true);
    expect(res.reason).toBe('active');
    expect(res.strength).toBeGreaterThan(0.8);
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
    expect(out[16]).toBeCloseTo(42, 5);
    expect(out[18]).toBeCloseTo(FOG_BOW_MIN_DISTANCE_M, 5);
    expect(out[19]).toBeCloseTo(FOG_BOW_MAX_HDR, 5);
    expect(out[23]).toBe(0);

    // reducedMotion freezes animTimeS to exact 0
    const frozen = packFogBowInto(
      ring,
      baseView({ yaw: 0, pitch: 0, h: 600 }),
      42,
      1920,
      1080,
      true,
      { sunElevRad: 0.25, sunAzRad: Math.PI },
      scratch,
      out,
      false,
    );
    expect(frozen).toBe(scratch.result);
    expect(frozen.active).toBe(true);
    expect(out[16]).toBe(0);
    expect(out[23]).toBe(1);
  });

  it('produces valid WGSL for both f32 and shader-f16 with empty-sky & near-distance rejection and zero forbidden builtins', () => {
    for (const [label, wgsl] of [
      ['f32', FOG_BOW_SHADER_WGSL],
      ['f16', FOG_BOW_SHADER_F16_WGSL],
    ] as const) {
      expect(wgsl).toContain('sceneDepth <= 1e-6');
      expect(wgsl).toContain('distM <= minDistM');
      expect(wgsl).toContain('override FB_HW_DEPTH: bool = false;');
      expect(wgsl).not.toContain('atan2(');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toContain('dpdx(');
      expect(wgsl).not.toContain('dpdy(');
      expect(wgsl).not.toContain('fwidth(');
      if (label === 'f16') {
        expect(wgsl).toContain('enable f16;');
        expect(wgsl).toContain('alias fb_f = f16;');
      } else {
        expect(wgsl).not.toContain('enable f16;');
        expect(wgsl).toContain('alias fb_f = f32;');
      }
    }
  });

  it('coalesces into depthless and read-only-depth sharedColorPass, falls back on writable depth, and handles dynres + f16 + stale init + destroy', async () => {
    const ring = openDayRing();
    const view = baseView();

    const f16Mock = makeMockDevice({ hasF16: true });
    const pass = createFogBowPass();
    await pass.init(f16Mock.device, ring);
    expect(pass.usingF16).toBe(true);
    expect(f16Mock.shaderLabels).toContain('fog-bow.f16');

    pass.setDebugOverride({ sunElevRad: 0.5, sunAzRad: 0 });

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
      internalWidth: 960,
      internalHeight: 540,
    });
    pass.encode(rwDepth.ctx);
    pass.encode(rwDepth.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(rwDepth.stats().sharedDraws).toBe(0);
    expect(rwDepth.stats().standaloneDraws).toBe(2);
    expect(rwDepth.stats().standaloneViewportArgs).toEqual([0, 0, 960, 540]);
    expect(rwDepth.stats().standaloneScissorArgs).toEqual([0, 0, 960, 540]);
    expect(rwDepth.stats().standaloneDescs[0]).toBe(rwDepth.stats().standaloneDescs[1]);

    // Missing frameUniforms safely fast-skips as uninitialized with 0 draws.
    pass.encode({ ...rwDepth.ctx, frameUniforms: undefined } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    // Low altitude -> 0 draws
    const lowCtx = makeMockCtx(ring, baseView({ h: 50 }), { sharedMode: 'depthless' });
    pass.encode(lowCtx.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('low-altitude');
    expect(lowCtx.stats().sharedDraws).toBe(0);

    pass.destroy();
    expect(f16Mock.stats().destroyBufferCount).toBe(1);
    pass.encode(depthless.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const deferredMock = makeMockDevice({ hasF16: false, deferPipeline: true });
    const pass2 = createFogBowPass();
    const initPromise = pass2.init(deferredMock.device, ring);
    pass2.destroy();
    deferredMock.resolveDeferred();
    await initPromise;
    expect(deferredMock.stats().createBufferCount).toBe(0);
  });

  it('meets Rule-9 CPU packing budget (budget: < 0.05 ms/frame, CI cap 10x = 0.5 ms)', async () => {
    const ring = openDayRing();
    const view = baseView();
    const scratch = createFogBowScratch();
    const out = new Float32Array(FOG_BOW_UNIFORM_FLOATS);
    const override = { sunElevRad: 0.5, sunAzRad: 0 };

    const n = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        packFogBowInto(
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
      `[fog-bow] packFogBowInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame (${perFrameMs.toFixed(5)} ms)`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('enforces hue-preserving Metal-3 WGSL, overflow-safe wrap, f16->f32 fallback, coalesced target freedom & 0-byte uniform dedup', async () => {
    for (const src of [FOG_BOW_SHADER_WGSL, FOG_BOW_SHADER_F16_WGSL]) {
      expect(src).not.toMatch(/\bdiscard\b/i);
      expect(src).toContain('clampFogBowHdr');
      expect(src).not.toContain('normalize(cross(refV, a))');
    }

    const ring = openDayRing();
    const wrapped = wrapFogBowAbsS({ ts0: 1e305, s: 29 }, ring.circumferenceM);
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

    const pass = createFogBowPass({ reducedMotion: true });
    await pass.init(fbDevice, ring);
    expect(pass.usingF16).toBe(false);
    pass.setDebugOverride({ sunElevRad: 0.5, sunAzRad: 0 });

    const sharedEnc = {
      setViewport() {},
      setScissorRect() {},
      setPipeline() {},
      setBindGroup() {},
      draw() {},
    };
    const coalescedOnlyCtx = {
      ring,
      view: baseView({ timeS: 10 }),
      timeS: 10,
      width: 1920,
      height: 1080,
      frameUniforms: { id: 'frame-u' } as unknown as GPUBuffer,
      depthView: { id: 'depth-v' } as unknown as GPUTextureView,
      sharedColorPass: { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: false },
    } as unknown as FrameContext;

    pass.encode(coalescedOnlyCtx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(FOG_BOW_UNIFORM_BYTES);
    expect(writeCalls).toBe(1);

    pass.encode({ ...coalescedOnlyCtx, timeS: 70, view: baseView({ timeS: 70 }) } as never);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCalls).toBe(1);
    pass.destroy();
  });
});
