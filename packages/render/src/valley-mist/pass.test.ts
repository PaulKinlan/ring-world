// Unit, lifecycle, fast-skip, WGSL contract, and Rule-9 CPU budget tests for ValleyMistPass (`?flags=valley-mist`).
import { type FrameContext, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  computeValleyMistStrength,
  isValleyMistOnOneillWindow,
  packValleyMistUniforms,
  shouldSkipValleyMist,
  wrapValleyMistAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import createValleyMistPass, {
  buildValleyMistShaderWgsl,
  flag,
  VALLEY_MIST_HDR_CAP,
  VALLEY_MIST_PASS_ORDER,
  VALLEY_MIST_SHADER_F16_WGSL,
  VALLEY_MIST_SHADER_WGSL,
  type ValleyMistPass,
} from './pass.ts';
import {
  VALLEY_MIST_CEILING_M,
  VALLEY_MIST_FLAG,
  VALLEY_MIST_MAX_ALPHA,
  VALLEY_MIST_MAX_CAM_H_M,
  VALLEY_MIST_MAX_SUN_Z,
  VALLEY_MIST_UNIFORM_FLOATS,
} from './types.ts';

function makeSpec(seed = 4455667n): RingSpec {
  const base = ringSpecFromName('valley-mist-test', { ringClass: 'small' }).spec;
  return {
    ...base,
    seed,
    oceanFraction: 0.45,
    atmosphere: { ...base.atmosphere, density: 1.0 },
  };
}

describe('valley-mist model, fast-skip gates, and WCAG alpha cap', () => {
  it('auto-discovers strictly behind ?flags=valley-mist at order 302 (between atmosphere and waterfalls/clouds)', () => {
    expect(flag).toBe(VALLEY_MIST_FLAG);
    expect(VALLEY_MIST_PASS_ORDER).toBe(PASS_ORDER.atmosphere + 2);
    expect(VALLEY_MIST_PASS_ORDER).toBeGreaterThan(PASS_ORDER.atmosphere);
    expect(VALLEY_MIST_PASS_ORDER).toBeLessThan(PASS_ORDER.clouds);

    const discovered = [{ id: 'valley-mist', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(discovered, new Set()).some((p) => p.id === 'valley-mist')).toBe(false);
    const entry = enabledPasses(discovered, new Set([VALLEY_MIST_FLAG])).find(
      (p) => p.id === 'valley-mist',
    );
    expect(entry).toBeDefined();
    const pass = entry?.module.default();
    expect(pass?.order).toBe(VALLEY_MIST_PASS_ORDER);
    pass?.destroy();
  });

  it('fast-skips airless worlds, dry deserts, bright high noon, and extreme orbit altitudes', () => {
    const spec = makeSpec();
    expect(shouldSkipValleyMist(spec, VALLEY_MIST_MAX_SUN_Z + 0.02, 80)).toBe(true);
    expect(shouldSkipValleyMist(spec, 0.85, 80)).toBe(true);
    expect(shouldSkipValleyMist(spec, 0.12, VALLEY_MIST_MAX_CAM_H_M + 1)).toBe(true);
    expect(shouldSkipValleyMist(spec, 0.12, Number.NaN)).toBe(true);
    expect(
      shouldSkipValleyMist(
        { ...spec, atmosphere: { ...spec.atmosphere, density: 0.01 } },
        0.12,
        80,
      ),
    ).toBe(true);
    expect(shouldSkipValleyMist({ ...spec, oceanFraction: 0.005 }, 0.12, 80)).toBe(true);

    // Golden dawn / cool blue-hour dusk activate cleanly and burn off monotonically toward noon.
    expect(shouldSkipValleyMist(spec, 0.12, 80)).toBe(false);
    expect(shouldSkipValleyMist(spec, -0.05, 320)).toBe(false);
    const dawn = computeValleyMistStrength(0.12, 0.9, 0.7, 1.0);
    const midMorning = computeValleyMistStrength(0.42, 1.0, 0.9, 1.0);
    const noon = computeValleyMistStrength(0.65, 1.0, 1.0, 1.0);
    expect(dawn).toBeGreaterThan(0.7);
    expect(midMorning).toBeGreaterThan(0);
    expect(dawn).toBeGreaterThan(midMorning);
    expect(noon).toBe(0);
    expect(computeValleyMistStrength(0.12, 0.9, 0.7, 0.01)).toBe(0);
  });

  it('sanitizes non-finite uniforms and runs well under CPU budget via measureBudget', async () => {
    const buf = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
    packValleyMistUniforms(buf, {
      camAbsS: Number.NaN,
      camU: Number.POSITIVE_INFINITY,
      camH: Number.NEGATIVE_INFINITY,
      animTimeS: Number.NaN,
      mistStrength: Number.NaN,
      sunDir: [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN],
      sunVis: Number.NaN,
      starRGB: [Number.NaN, -1, Number.POSITIVE_INFINITY],
      warmth: Number.NaN,
      tintRGB: [Number.NaN, Number.NaN, -5],
      skyLight: Number.NaN,
      windS: Number.NaN,
      windU: Number.NaN,
      radiusM: -100,
      reducedMotion: true,
    });
    for (let i = 0; i < buf.length; i++) {
      expect(Number.isFinite(buf[i])).toBe(true);
    }
    expect(buf[3]).toBe(0); // reducedMotion freezes wrapped time to 0
    expect(buf[5]).toBe(VALLEY_MIST_CEILING_M);
    expect(buf[7]).toBeCloseTo(VALLEY_MIST_MAX_ALPHA, 5);
    expect(buf[23]).toBe(1);

    const n = 25_000;
    const m = await measureBudget(
      () => {
        for (let k = 0; k < n; k++) {
          packValleyMistUniforms(buf, {
            camAbsS: k * 19.1,
            camU: (k % 17) * 14,
            camH: 95,
            animTimeS: k * 0.05,
            mistStrength: 0.85,
            sunDir: [0.95, 0.1, 0.14],
            sunVis: 0.85,
            starRGB: [1, 0.96, 0.9],
            warmth: 0.75,
            tintRGB: [0.45, 0.65, 0.95],
            skyLight: 0.65,
            windS: 2.4,
            windU: -0.5,
            radiusM: 120_000,
            reducedMotion: false,
          });
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const nsPerFrame = (m.normalisedMs * 1e6) / n;
    // Real budget <= 1,500 ns per frame; CI 10x cap 15,000 ns.
    console.log(`ValleyMistPass CPU pack: ${nsPerFrame.toFixed(0)} ns/frame (norm)`);
    expect(nsPerFrame).toBeLessThan(15_000);
  });
});

describe('ValleyMistPass lifecycle, coalescing, and WGSL safety (Node mock GPU)', () => {
  it('skips high noon with 0 draws, coalesces at dawn/dusk, cancels stale async init, and guards rp.end', async () => {
    expect(VALLEY_MIST_SHADER_WGSL).toContain('if (depth <= 1e-6)');
    expect(VALLEY_MIST_SHADER_WGSL).toContain(
      'if (camH > ceilingM * 1.8 && hitH > ceilingM * 1.25)',
    );
    expect(VALLEY_MIST_SHADER_WGSL).toContain('if (dims.x <= 0 || dims.y <= 0)');
    expect(VALLEY_MIST_SHADER_WGSL).not.toContain('dpdx(');
    expect(VALLEY_MIST_SHADER_WGSL).not.toContain('dpdy(');
    expect(VALLEY_MIST_SHADER_WGSL).not.toContain('fwidth(');
    expect(VALLEY_MIST_SHADER_WGSL).not.toContain('pow(');

    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };

    try {
      let createBufCalls = 0;
      const pending: Array<() => void> = [];
      let drawCalls = 0;
      let sharedDraws = 0;
      let passEnded = 0;
      let rpThrow = false;

      const device = {
        createShaderModule: () => ({}) as GPUShaderModule,
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBuffer: () => {
          createBufCalls++;
          return { destroy: () => {} } as unknown as GPUBuffer;
        },
        createRenderPipelineAsync: () =>
          new Promise<GPURenderPipeline>((resolve) => {
            pending.push(() => resolve({} as GPURenderPipeline));
          }),
        createBindGroup: () => ({}) as GPUBindGroup,
        queue: { writeBuffer: () => {} },
      } as unknown as GPUDevice;

      const ring = makeSpec();
      const pass = createValleyMistPass() as ValleyMistPass;

      // Cancel mid-async compile: must not allocate paramsBuffer on stale resolve.
      await pass.init(device, ring);
      expect(createBufCalls).toBe(0);
      const warmup1 = pass.warmupGpu();
      pass.destroy();
      while (pending.length > 0) pending.shift()?.();
      await warmup1;
      expect(createBufCalls).toBe(0);

      // Normal warmup resolves depthless + read-only-depth pipelines.
      await pass.init(device, ring);
      const warmup2 = pass.warmupGpu();
      while (pending.length > 0) pending.shift()?.();
      await warmup2;
      expect(createBufCalls).toBe(1);

      const encoder = {
        beginRenderPass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {
            drawCalls++;
            if (rpThrow) throw new Error('boom');
          },
          end: () => {
            passEnded++;
          },
        }),
      } as unknown as GPUCommandEncoder;

      const baseCtx: FrameContext = {
        device,
        encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: {
          ts0: 0,
          s: 0,
          u: 0,
          h: 90,
          yaw: 0,
          pitch: -0.1,
          fovRad: 1,
          timeS: 0,
        } as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 90 },
        ring,
        timeS: 0,
        quality: 'high',
        width: 1280,
        height: 720,
      };

      // High noon (sunDirZ > 0.55) -> 0 GPU draws.
      pass.setDebugOverride({ sunDirZ: 0.85 });
      pass.encode(baseCtx);
      expect(pass.lastDrawn).toBe(false);
      expect(drawCalls).toBe(0);

      // Golden dawn (sunDirZ = 0.12) -> draws standalone and closes rp cleanly.
      pass.setDebugOverride({ sunDirZ: 0.12 });
      pass.encode(baseCtx);
      expect(pass.lastDrawn).toBe(true);
      expect(pass.lastCoalesced).toBe(false);
      expect(drawCalls).toBe(1);
      expect(passEnded).toBe(1);

      // Shared color pass -> coalesces cleanly with 0 extra render passes.
      pass.encode({
        ...baseCtx,
        sharedColorPass: {
          hasDepth: false,
          encoder: {
            setViewport: () => {},
            setScissorRect: () => {},
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              sharedDraws++;
            },
          } as unknown as GPURenderPassEncoder,
        },
      } as unknown as FrameContext);
      expect(pass.lastDrawn).toBe(true);
      expect(pass.lastCoalesced).toBe(true);
      expect(sharedDraws).toBe(1);

      // Exception during standalone draw still runs rp.end() via finally.
      rpThrow = true;
      expect(() => pass.encode(baseCtx)).toThrow('boom');
      expect(passEnded).toBe(2);

      pass.destroy();
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });

  it('enables shader-f16 + VM_HW_DEPTH, falls back to f32 & sync pipeline, honors 5-arg viewports, and guards null ctx/writeBuffer', async () => {
    const f32Wgsl = buildValleyMistShaderWgsl(false);
    const f16Wgsl = buildValleyMistShaderWgsl(true);
    expect(VALLEY_MIST_SHADER_WGSL).toBe(f32Wgsl);
    expect(f32Wgsl).toContain('override VM_HW_DEPTH: bool = false;');
    expect(f32Wgsl).toContain('unprojBase');
    expect(f32Wgsl).toContain('exp2(');
    expect(f32Wgsl).toContain('if (!(dist2 > 64.0 && dist2 <= 1e24))');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias vmf16 = f16;');

    const ring = makeSpec();
    const createShaderModule = vi.fn(
      ({ code }: { code: string }) => ({ code }) as unknown as GPUShaderModule,
    );
    const createBindGroupLayout = vi.fn(
      (_desc: GPUBindGroupLayoutDescriptor) => ({}) as GPUBindGroupLayout,
    );
    const createRenderPipeline = vi.fn((desc: GPURenderPipelineDescriptor) => ({
      label: desc.label,
      depthStencil: desc.depthStencil,
    }));
    const writeBuffer = vi.fn();
    const f16SyncDevice = {
      features: { has: (f: string) => f === 'shader-f16' },
      createShaderModule,
      createBindGroupLayout,
      createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
      createRenderPipeline,
      createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = createValleyMistPass() as ValleyMistPass;
    await pass.init(f16SyncDevice, ring);
    await pass.warmupGpu();
    expect(pass.usedF16).toBe(true);
    expect(createShaderModule.mock.calls[0]?.[0]?.code).toContain('enable f16;');
    const bglEntries = createBindGroupLayout.mock.calls[0]?.[0]?.entries as Array<{
      binding: number;
      visibility: number;
    }>;
    expect(bglEntries.map((e) => e.visibility)).toEqual([0x3, 0x3, 0x3]);
    expect(createRenderPipeline).toHaveBeenCalledTimes(2);
    expect(createRenderPipeline.mock.calls[1]?.[0]?.vertex?.constants).toEqual({ VM_HW_DEPTH: 1 });
    expect(createRenderPipeline.mock.calls[1]?.[0]?.depthStencil).toEqual({
      format: 'depth32float',
      depthWriteEnabled: false,
      depthCompare: 'less',
    });

    // Null/partial context guard runs before touching ctx.view.h (no throw) and avoids writeBuffer.
    pass.setDebugOverride({ sunDirZ: 0.12 });
    pass.encode({} as FrameContext);
    expect(pass.lastDrawn).toBe(false);
    expect(writeBuffer).not.toHaveBeenCalled();

    // Missing beginRenderPass without sharedColorPass returns before writeBuffer.
    const partialCtx = {
      view: { ts0: 0, s: 0, u: 0, h: 90, yaw: 0, pitch: -0.1, fovRad: 1, timeS: 0 },
      ring,
      timeS: 0,
      width: 1920,
      height: 1080,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      encoder: {} as GPUCommandEncoder,
    } as unknown as FrameContext;
    pass.encode(partialCtx);
    expect(pass.lastDrawn).toBe(false);
    expect(writeBuffer).not.toHaveBeenCalled();

    // Standalone encode applies 5-arg dynres viewport and read-only depthStencilAttachment.
    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const setPipeline = vi.fn();
    const draw = vi.fn();
    const end = vi.fn();
    let seenDepthView: unknown;
    let seenDepthReadOnly: unknown;
    let lastPassDesc: GPURenderPassDescriptor | undefined;
    const beginRenderPass = vi.fn((desc: GPURenderPassDescriptor) => {
      lastPassDesc = desc;
      seenDepthView = desc.depthStencilAttachment?.view;
      seenDepthReadOnly = desc.depthStencilAttachment?.depthReadOnly;
      return {
        setViewport,
        setScissorRect,
        setPipeline,
        setBindGroup: vi.fn(),
        draw,
        end,
      };
    });
    const dv = { id: 'vm-depth' } as unknown as GPUTextureView;
    pass.encode({
      ...partialCtx,
      depthView: dv,
      encoder: { beginRenderPass } as unknown as GPUCommandEncoder,
      targets: { internalWidth: 960, internalHeight: 0 },
    } as unknown as FrameContext);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastCoalesced).toBe(false);
    expect(seenDepthView).toBe(dv);
    expect(seenDepthReadOnly).toBe(true);
    expect(lastPassDesc?.depthStencilAttachment?.view).toBeUndefined();
    expect(setPipeline).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'valley-mist (ro-depth)' }),
    );
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 1080, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 1080);
    expect(end).toHaveBeenCalledTimes(1);

    pass.destroy();
    expect(pass.usedF16).toBe(false);

    // Non-f16 fallback uses VALLEY_MIST_SHADER_WGSL (pure f32).
    const f32SyncDevice = {
      ...f16SyncDevice,
      features: { has: () => false },
    } as unknown as GPUDevice;
    await pass.init(f32SyncDevice, ring);
    await pass.warmupGpu();
    expect(pass.usedF16).toBe(false);
    expect(createShaderModule.mock.calls[1]?.[0]?.code).toBe(VALLEY_MIST_SHADER_WGSL);
    pass.destroy();
  });

  it('composes shader-f16 and f32 WGSL with hue-preserving HDR cap, skips O-Neill Option B glass strips, applies standalone 5-arg viewport, and tracks usingF16', async () => {
    const f32Wgsl = buildValleyMistShaderWgsl(false);
    const f16Wgsl = buildValleyMistShaderWgsl(true);
    expect(f32Wgsl).toBe(VALLEY_MIST_SHADER_WGSL);
    expect(f16Wgsl).toBe(VALLEY_MIST_SHADER_F16_WGSL);
    expect(VALLEY_MIST_HDR_CAP).toBeCloseTo(0.92, 5);
    expect(f32Wgsl).toContain('alias vmf16 = f32;');
    expect(f32Wgsl).not.toContain('enable f16;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias vmf16 = f16;');
    expect(f16Wgsl).toContain('alias vmvec3 = vec3<f16>;');

    for (const src of [f32Wgsl, f16Wgsl]) {
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(src).not.toMatch(/\bmeta\s*:/);
      expect(src).toContain('vmClampHdr(');
      const smoothsteps = [
        ...src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g),
      ];
      expect(smoothsteps.length).toBeGreaterThanOrEqual(1);
      for (const m of smoothsteps) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    // O'Neill Option B glass window strip skip vs Land Strip & Option A / Open Ring using multi-tile absS.
    const base = makeSpec();
    const circM = 192_000;
    const openRing = { ...base, circumferenceM: circM, ends: 'rim' as const };
    const optionA = { ...base, circumferenceM: circM, ends: 'caps' as const, bands: 1 };
    const optionBEven = { ...base, circumferenceM: circM, ends: 'caps' as const, bands: 6 };
    const optionBOdd = { ...base, circumferenceM: circM, ends: 'caps' as const, bands: 3 };

    const landAbsS = Math.round(circM * 0.08);
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landPos = { ts0: landTs0, s: landAbsS - landTs0 * TILE_BASE_M, u: 0, h: 80 };
    const winAbsS = Math.round(circM * 0.25);
    const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
    const winPos = { ts0: winTs0, s: winAbsS - winTs0 * TILE_BASE_M, u: 0, h: 80 };

    expect(isValleyMistOnOneillWindow(openRing, winPos)).toBe(false);
    expect(isValleyMistOnOneillWindow(optionA, winPos)).toBe(false);
    for (const optB of [optionBEven, optionBOdd]) {
      expect(isValleyMistOnOneillWindow(optB, landPos)).toBe(false);
      expect(isValleyMistOnOneillWindow(optB, winPos)).toBe(true);
      expect(shouldSkipValleyMist(optB, 0.12, 80, null, landPos)).toBe(false);
      expect(shouldSkipValleyMist(optB, 0.12, 80, null, winPos)).toBe(true);
    }

    // Hardware shader-f16 activation, f32 fallback, destroy() reset, and standalone 5-arg dynamic viewport.
    const codes: string[] = [];
    const viewports: number[][] = [];
    const scissors: number[][] = [];
    const makeDevice = (hasF16: boolean) =>
      ({
        features: new Set(hasF16 ? ['shader-f16'] : []),
        createShaderModule: (d: { code: string }) => {
          codes.push(d.code);
          return {};
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {} },
      }) as unknown as GPUDevice;

    const pass = createValleyMistPass() as ValleyMistPass;
    await pass.init(makeDevice(true), base);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(codes[0]).toContain('enable f16;');

    pass.setDebugOverride({ sunDirZ: 0.12 });
    pass.encode({
      device: makeDevice(true),
      encoder: {
        beginRenderPass: () => ({
          setViewport: (...args: number[]) => viewports.push(args),
          setScissorRect: (...args: number[]) => scissors.push(args),
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {},
          end: () => {},
        }),
      },
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ts0: 0, s: 0, u: 0, h: 90, yaw: 0, pitch: -0.1, fovRad: 1, timeS: 0 },
      origin: { absS: 0, u: 0, h: 90 },
      ring: base,
      timeS: 0,
      quality: 'high',
      width: 1920,
      height: 1080,
      targets: { internalWidth: 960, internalHeight: 540 },
    } as never);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastCoalesced).toBe(false);
    expect(viewports).toEqual([[0, 0, 960, 540, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 960, 540]]);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    await pass.init(makeDevice(false), base);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(codes[1]).toContain('alias vmf16 = f32;');
    expect(codes[1]).not.toContain('enable f16;');
    pass.destroy();
  });

  it('hardens extreme ts0=1e305 wrap, defaulted Option B bands, shader-f16->f32 fallback, sharedColorPass without standalone views, and 0-byte upload dedup', async () => {
    const base = makeSpec();
    const circM = 192_000;
    // Overflow-safe modular wrap stays finite at ts0 = 1e305 with -0 -> 0 normalization.
    const wrappedHuge = wrapValleyMistAbsS({ ts0: 1e305, s: 12.5 }, circM);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(circM);
    expect(Object.is(wrapValleyMistAbsS({ ts0: 0, s: -0 }, circM), 0)).toBe(true);

    // Defaulted Option B cylinder (`ends: 'caps'`, `bands: undefined`, `generator: 'oneill-banded-v1'`)
    // resolves 3L+3W glass strips even at extreme ts0 = 1e305.
    const defaultedOptB = {
      ...base,
      circumferenceM: circM,
      ends: 'caps' as const,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const winAbsS = Math.round(circM * 0.25);
    const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
    expect(
      isValleyMistOnOneillWindow(defaultedOptB, {
        ts0: winTs0,
        s: winAbsS - winTs0 * TILE_BASE_M,
        u: 0,
        h: 80,
      }),
    ).toBe(true);
    expect(() =>
      isValleyMistOnOneillWindow(defaultedOptB, { ts0: 1e305, s: 0, u: 0, h: 80 }),
    ).not.toThrow();

    // WGSL uses Metal-3 ordered finite checks & hue-preserving f32 vmClampHdr with guarded clipPos.w.
    for (const src of [VALLEY_MIST_SHADER_WGSL, VALLEY_MIST_SHADER_F16_WGSL]) {
      expect(src).toContain('fn vmIsFinite(');
      expect(src).toContain('fn vmClampHdr(rgb: vec3<f32>)');
      expect(src).toContain('if (!(abs(clipPos.w) > 1e-6))');
      expect(src).toContain('sunDirAndCurv');
      expect(src).toContain('if (tauMax <= 1e-4)');
      expect(src).not.toContain('discard;');
    }

    // shader-f16 compile failure cleanly falls back to pure f32.
    const codes: string[] = [];
    const writeBuffer = vi.fn();
    let f16FailedOnce = false;
    const fallbackDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: (d: { code: string }) => {
        codes.push(d.code);
        return { isF16: d.code.includes('enable f16;') };
      },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: { vertex?: { module?: { isF16?: boolean } } }) => {
        if (desc.vertex?.module?.isF16 && !f16FailedOnce) {
          f16FailedOnce = true;
          throw new Error('f16 pipeline compile failed');
        }
        return { label: 'vm-fallback' };
      },
      createBuffer: () => ({ destroy: vi.fn() }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = createValleyMistPass() as ValleyMistPass;
    pass.setReducedMotion(true);
    await pass.init(fallbackDevice, base);
    await pass.warmupGpu();
    expect(pass.usedF16).toBe(false);
    expect(codes.length).toBe(2);
    expect(codes[0]).toContain('enable f16;');
    expect(codes[1]).not.toContain('enable f16;');

    // Coalesces into sharedColorPass without standalone colorView/encoder, and deduplicates
    // bit-exact steady-state reducedMotion frames to 0 uploaded bytes even as ctx.timeS advances.
    pass.setDebugOverride({ sunDirZ: 0.12, mistStrength: 0.85 });
    const sharedDraw = vi.fn();
    const sharedCtx = {
      width: 1280,
      height: 720,
      timeS: 10.0,
      quality: 'high' as const,
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      view: { ts0: 1e305, s: 12.5, u: 0, h: 80, yaw: 0, pitch: -0.1, fovRad: 1, timeS: 10.0 },
      sharedColorPass: {
        hasDepth: false,
        encoder: {
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: sharedDraw,
        },
      },
    } as unknown as FrameContext;

    pass.encode(sharedCtx);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastUploadedBytes).toBe(VALLEY_MIST_UNIFORM_FLOATS * 4);
    expect(writeBuffer).toHaveBeenCalledTimes(1);

    pass.encode({ ...sharedCtx, timeS: 42.5 } as unknown as FrameContext);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(sharedDraw).toHaveBeenCalledTimes(2);
    pass.destroy();
  });
});
