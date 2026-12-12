import type { RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { createTwilightArchScratch, packTwilightArchInto, wrapTwilightArchAbsS } from './model.ts';
import * as localPassModule from './pass.ts';
import {
  createTwilightArchPass,
  flag,
  TWILIGHT_ARCH_PASS_ORDER,
  TWILIGHT_ARCH_SHADER_F16_WGSL,
  TWILIGHT_ARCH_SHADER_WGSL,
  TwilightArchPass,
} from './pass.ts';
import {
  TWILIGHT_ARCH_FLAG,
  TWILIGHT_ARCH_MAX_HDR,
  TWILIGHT_ARCH_UNIFORM_BYTES,
  TWILIGHT_ARCH_UNIFORM_FLOATS,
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
    pitch: 0.12,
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

describe('TwilightArchPass (?flags=twilight-arch)', () => {
  it('auto-discovers behind ?flags=twilight-arch at unused order 341', () => {
    const all = [{ id: 'twilight-arch', module: localPassModule }] satisfies PassEntry[];
    const off = enabledPasses(all, new Set());
    const on = enabledPasses(all, new Set([TWILIGHT_ARCH_FLAG]));
    expect(off.some((p) => p.id === 'twilight-arch')).toBe(false);
    const entry = on.find((p) => p.id === 'twilight-arch');
    expect(entry).toBeDefined();
    const inst = entry?.module.default();
    expect(inst?.name).toBe('twilight-arch');
    expect(inst?.order).toBe(TWILIGHT_ARCH_PASS_ORDER);
    expect(TWILIGHT_ARCH_PASS_ORDER).toBe(341);
    expect(flag).toBe(TWILIGHT_ARCH_FLAG);
  });

  it('fast-skips closed cylinders, vacuum, wrecked, and bright midday; separates twilight Belt of Venus vs deep-night Zodiacal Light', () => {
    const out = new Float32Array(TWILIGHT_ARCH_UNIFORM_FLOATS);
    expect(out.byteLength).toBe(TWILIGHT_ARCH_UNIFORM_BYTES);
    const scratch = createTwilightArchScratch();
    const open = orbitalRing();
    const view = defaultView();

    // Closed O'Neill cylinder -> 0-draw skip
    expect(
      packTwilightArchInto(
        orbitalRing({ ends: 'caps', bands: 6 }),
        view,
        0,
        1920,
        1080,
        false,
        null,
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'cylinder' });

    // Airless vacuum -> 0-draw skip
    expect(
      packTwilightArchInto(
        orbitalRing({ atmosphere: { ...open.atmosphere, density: 0 } }),
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'vacuum' });

    // Wrecked -> 0-draw skip
    const wrecked = { ...open, condition: 'wrecked' } as unknown as RingSpec;
    expect(
      packTwilightArchInto(
        wrecked,
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'wrecked' });

    // Bright midday (`sunElev = 0.6 > 0.14 rad`) -> 0-draw skip
    expect(
      packTwilightArchInto(
        open,
        view,
        0,
        1920,
        1080,
        false,
        { sunElevRad: 0.6 },
        scratch,
        out,
        false,
      ),
    ).toMatchObject({ active: false, reason: 'daylight' });

    // Dawn/Dusk twilight (`sunElev = -0.01 rad`) -> Belt of Venus + Antitwilight Arch active, zodiacal = 0
    const tw = packTwilightArchInto(
      open,
      view,
      0,
      1920,
      1080,
      false,
      { sunElevRad: -0.01 },
      scratch,
      out,
      false,
    );
    expect(tw).toBe(scratch.result);
    expect(tw.active).toBe(true);
    expect(tw.regime).toBe('twilight');
    expect(tw.twilightWeight).toBeGreaterThan(0.9);
    expect(tw.zodiacalWeight).toBe(0);
    expect(out[11]).toBeCloseTo(TWILIGHT_ARCH_MAX_HDR, 6);

    // Deep night (`sunElev = -0.45 rad`) -> Zodiacal Light / Gegenschein active, twilight = 0
    const zod = packTwilightArchInto(
      open,
      view,
      0,
      1920,
      1080,
      false,
      { sunElevRad: -0.45 },
      scratch,
      out,
      false,
    );
    expect(zod).toBe(scratch.result);
    expect(zod.active).toBe(true);
    expect(zod.regime).toBe('zodiacal');
    expect(zod.zodiacalWeight).toBe(1);
    expect(zod.twilightWeight).toBe(0);
  });

  it('packs exact left-handed Arcward camera basis (camRight = (0, 1, 0) at yaw = 0), freezes reducedMotion, and meets CPU budget', async () => {
    const out = new Float32Array(TWILIGHT_ARCH_UNIFORM_FLOATS);
    const scratch = createTwilightArchScratch();
    const ring = orbitalRing();
    const v0 = defaultView({ yaw: 0, pitch: 0 });
    const res = packTwilightArchInto(
      ring,
      v0,
      42.5,
      1920,
      1080,
      true,
      { sunElevRad: -0.01 },
      scratch,
      out,
      false,
    );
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
        packTwilightArchInto(
          ring,
          v0,
          12.5,
          1920,
          1080,
          false,
          { sunElevRad: -0.01 },
          scratch,
          out,
          false,
        );
      }
    });
    const perFrameMs = m.normalisedMs / n;
    console.info(
      `[twilight-arch] packTwilightArchInto normalised=${(perFrameMs * 1e6).toFixed(1)} ns/frame`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });

  it('enforces WGSL safety invariants on both f32 and shader-f16 shaders', () => {
    for (const src of [TWILIGHT_ARCH_SHADER_WGSL, TWILIGHT_ARCH_SHADER_F16_WGSL]) {
      expect(src).not.toContain('pow(');
      expect(src).not.toContain('dpdx(');
      expect(src).not.toContain('dpdy(');
      expect(src).not.toContain('fwidth(');
      expect(src).not.toMatch(/\bdiscard\b/);
      expect(src).not.toMatch(/\b([a-zA-Z_]\w*)\s*==\s*\1\b/);
      expect(src).toContain('sceneDepth > 1e-6');
      expect(src).toContain('clampTwilightArchHdr');
      expect(src).toContain('select(ndc.x, 2.0, depthMissing)');
      expect(src).not.toContain('select(select(0.0, 1e-6, TA_HW_DEPTH), 2.0, depthMissing)');
    }
    expect(TWILIGHT_ARCH_SHADER_F16_WGSL).toContain('enable f16;');
    expect(TWILIGHT_ARCH_SHADER_WGSL).not.toContain('enable f16;');
  });

  it('coalesces into depthless/read-only sharedColorPass, avoids writable depth, selects f16/f32, and cancels stale init', async () => {
    const gpuF16 = makeMockGpu({ hasF16: true });
    const ring = orbitalRing();
    const pass = createTwilightArchPass();
    await pass.init(gpuF16.device, ring);
    expect(gpuF16.shaderCodes).toHaveLength(0);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(true);
    expect(gpuF16.shaderCodes[0]).toContain('enable f16;');

    // Midday (s = 0, timeS = 0 => sun overhead) -> 0 draws
    pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'depthless' }));
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('daylight');

    // Dusk twilight via override -> coalesces in depthless & read-only depth
    pass.setDebugOverride({ sunElevRad: -0.01 });
    pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'depthless' }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastRegime).toBe('twilight');

    pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'readonly-depth' }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);

    // Writable depth -> falls back to standalone color-only pass
    pass.encode(gpuF16.makeCtx(ring, { sharedMode: 'writable-depth' }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(false);
    expect(gpuF16.getPassBegins()).toBe(1);
    expect(gpuF16.getPassEnds()).toBe(1);

    pass.destroy();
    expect(gpuF16.destroyed).toContain('twilight-arch-uniforms');

    // Stale async warmup cancelled cleanly
    const gpuSlow = makeMockGpu({ hasF16: false, deferAsync: true });
    const pass2 = new TwilightArchPass();
    await pass2.init(gpuSlow.device, ring);
    const p = pass2.warmupGpu();
    pass2.destroy();
    gpuSlow.resolveAllAsync();
    await p;
    pass2.encode(gpuSlow.makeCtx(ring, { sharedMode: 'depthless' }));
    expect(pass2.lastDrawCalls).toBe(0);
    expect(pass2.lastSkipReason).toBe('uninitialized');
  });

  it('compiles TA_HW_DEPTH Early-Z pipeline, sets 5-arg 640x360 & fallback viewports on standalone, guards missing inputs, and cleans views on throw', async () => {
    expect(TWILIGHT_ARCH_SHADER_WGSL).toContain('override TA_HW_DEPTH: bool = false');
    expect(TWILIGHT_ARCH_SHADER_WGSL).toContain('if (!TA_HW_DEPTH)');
    expect(TWILIGHT_ARCH_SHADER_F16_WGSL).toContain('textureDimensions(depthTex, 0)');
    expect(TWILIGHT_ARCH_SHADER_F16_WGSL).not.toContain('discard;');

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

    const ring = orbitalRing();
    const pass = createTwilightArchPass();
    await pass.init(dev, ring);
    await pass.warmupGpu();
    pass.setDebugOverride({ sunElevRad: -0.01 });

    expect(bglVis).toEqual([0x3, 0x3, 0x3]);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.vertex.constants).toEqual({ TA_HW_DEPTH: 0 });
    expect(pipeDescs[0]?.fragment?.constants).toEqual({ TA_HW_DEPTH: 0 });
    expect(pipeDescs[0]?.depthStencil).toBeUndefined();
    expect(pipeDescs[1]?.vertex.constants).toEqual({ TA_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.fragment?.constants).toEqual({ TA_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.depthStencil).toMatchObject({
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });

    const mkSaCtx = (opts: { iw?: number; ih?: number; badEnc?: boolean; noFu?: boolean } = {}) =>
      ({
        ring,
        view: defaultView(),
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
      }) as unknown as HifiFrameContext;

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
      'pipe:twilight-arch (ro-depth)',
      'draw:3,1',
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

  it('handles overflow-safe ts0 wrapping, 0-byte steady-state uniform dedup, and async-to-sync + shader-f16 fallback', async () => {
    const ring = orbitalRing();
    const wrapped = wrapTwilightArchAbsS({ ts0: 1e305, s: 55.25 }, ring.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(ring.circumferenceM);
    expect(Object.is(wrapTwilightArchAbsS({ ts0: 0, s: -0 }, ring.circumferenceM), 0)).toBe(true);

    // Async-to-sync and shader-f16 -> f32 fallback in init().
    const gpu = makeMockGpu({ hasF16: true });
    gpu.device.createRenderPipelineAsync = vi.fn(async () => {
      throw new Error('async pipeline failed');
    }) as unknown as GPUDevice['createRenderPipelineAsync'];
    let syncAttempts = 0;
    gpu.device.createRenderPipeline = vi.fn(() => {
      syncAttempts += 1;
      if (syncAttempts === 1) throw new Error('f16 pipeline rejected');
      return {} as GPURenderPipeline;
    }) as unknown as GPUDevice['createRenderPipeline'];

    const pass = createTwilightArchPass({ reducedMotion: true });
    await pass.init(gpu.device, ring);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(false);
    expect(gpu.shaderCodes[0]).toContain('enable f16;');
    expect(gpu.shaderCodes[1]).not.toContain('enable f16;');

    pass.setDebugOverride({ sunElevRad: -0.01 });
    pass.encode(gpu.makeCtx(ring, { sharedMode: 'depthless', timeS: 10 }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(TWILIGHT_ARCH_UNIFORM_BYTES);
    expect(gpu.device.queue.writeBuffer).toHaveBeenCalledTimes(1);

    pass.encode(gpu.makeCtx(ring, { sharedMode: 'depthless', timeS: 600 }));
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(gpu.device.queue.writeBuffer).toHaveBeenCalledTimes(1);
    pass.destroy();
  });
});
