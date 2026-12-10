import { type FrameContext, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { beforeAll, describe, expect, it } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { ONEILL_CYLINDER_PRESETS } from '../sky/oneill.ts';
import {
  createTerminatorVisualState,
  isTerminatorWeatherOnOneillWindow,
  packTerminatorVisualUniforms,
  TERMINATOR_WEATHER_HDR_CAP,
  TERMINATOR_WEATHER_UNIFORM_FLOATS,
  terminatorWeatherOneillBandPairCount,
} from './config.ts';
import {
  buildTerminatorWeatherShaderWgsl,
  createTerminatorWeatherPass,
  TERMINATOR_WEATHER_SHADER_F16_WGSL,
  TERMINATOR_WEATHER_SHADER_WGSL,
  TerminatorWeatherPass,
} from './pass.ts';
import bodyWgsl from './weather-terminator.wgsl?raw';

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  g.GPUBufferUsage ??= {
    MAP_READ: 1,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    QUERY_RESOLVE: 512,
  };
});

function testRing(): RingSpec {
  return ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
}

describe('TerminatorWeatherPass WGSL & lifecycle (#1278)', () => {
  it('derives NDC from internal depthTex dims (not frame.viewport) and guards normalize() against zero vectors', () => {
    expect(TERMINATOR_WEATHER_SHADER_WGSL).toContain('fn vs(');
    expect(TERMINATOR_WEATHER_SHADER_WGSL).toContain('fn fs(');
    expect(bodyWgsl).toContain('let invInternal = 1.0 / vec2<f32>(safeDims);');
    expect(bodyWgsl).not.toContain('frame.viewport');
    expect(bodyWgsl).not.toContain('normalize(viewDir + sunDir)');
    expect(bodyWgsl).not.toContain('normalize(tw.sunAndGust');
    expect(bodyWgsl).toContain('if (dims.x <= 0 || dims.y <= 0)');
    expect(bodyWgsl).toContain('u32(max(tw.mistColor.w, 0.0) * 65535.0)');
    expect(bodyWgsl).toContain('let forwardPhase = fwd2 * fwd2;');
    expect(bodyWgsl).toContain('let grazingSpec = hz8 * hz8 * hz4;');
    expect(bodyWgsl).toContain('1.0 - smoothstep(14.0, 110.0, dist)');
    expect(bodyWgsl).not.toContain('smoothstep(110.0, 14.0');
    expect(bodyWgsl).not.toContain('pow(');
    expect(bodyWgsl).toContain('twHashFinal');
    expect(bodyWgsl).toContain('if (mistScale > 1e-5 && dist > 2.0)');
    expect(bodyWgsl).toContain('if (phaseSign < 0.0 && gustLevel > 1e-4)');
    expect(bodyWgsl).toContain('if (sparkleHash > 0.92)');
  });

  it('cancels stale async init without leaking buffers, sizes coalesced viewport to internal dims, and closes standalone pass in try/finally', async () => {
    let resolvePipe!: (pipe: GPURenderPipeline) => void;
    let createBufferCalls = 0;
    const destroyedBuffers: string[] = [];
    const viewports: [number, number, number, number][] = [];
    const scissors: [number, number, number, number][] = [];
    let endCalls = 0;
    let capturedDesc: GPURenderPassDescriptor | null = null;
    let throwOnBegin = false;
    let throwOnDraw = false;

    const device = {
      queue: { writeBuffer: () => {} },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<GPURenderPipeline>((res) => {
          resolvePipe = res;
        }),
      createBuffer: (desc: GPUBufferDescriptor) => {
        createBufferCalls++;
        const label = desc.label ?? `buf-${createBufferCalls}`;
        return {
          label,
          destroy: () => destroyedBuffers.push(label),
        };
      },
      createBindGroup: () => ({}),
    } as unknown as GPUDevice;

    const ring = testRing();
    const pass = new TerminatorWeatherPass();

    // 1. Destroy while async pipeline compilation is in flight -> zero buffers allocated or leaked.
    const initPromise = pass.init(device, ring);
    pass.destroy();
    resolvePipe({} as GPURenderPipeline);
    await initPromise;
    expect(createBufferCalls).toBe(0);
    expect(destroyedBuffers).toEqual([]);

    // 2. Normal async init succeeds and coalesced pass uses targets.internalWidth/internalHeight.
    const syncDevice = {
      ...device,
      createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
    } as unknown as GPUDevice;
    await pass.init(syncDevice, ring);
    pass.setDebugOverride({ phase: 'dawn', mistDensity: 0.6, dewGlint: 0.5, gustLevel: 0.2 });

    const encoder = {
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        if (throwOnBegin) throw new Error('simulated beginRenderPass throw');
        return {
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {
            if (throwOnDraw) throw new Error('simulated draw throw');
          },
          end: () => {
            endCalls++;
          },
        };
      },
    } as unknown as GPUCommandEncoder;

    const sharedEncoder = {
      setViewport: (x: number, y: number, w: number, h: number) => viewports.push([x, y, w, h]),
      setScissorRect: (x: number, y: number, w: number, h: number) => scissors.push([x, y, w, h]),
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {},
    } as unknown as GPURenderPassEncoder;

    const baseCtx: FrameContext = {
      device: syncDevice,
      encoder,
      colorView: { id: 'color' } as unknown as GPUTextureView,
      depthView: { id: 'depth' } as unknown as GPUTextureView,
      frameUniforms: { id: 'fu' } as unknown as GPUBuffer,
      width: 1920,
      height: 1080,
      view: {
        ts0: 0,
        s: 100,
        u: 0,
        h: 10,
        yaw: 0,
        pitch: 0,
        fovRad: 1.1,
        timeS: 10,
      } as ViewState,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      quality: 'high',
      timeS: 10,
    };

    const hifiCtx: HifiFrameContext = {
      ...baseCtx,
      targets: {
        views: {},
        textures: {},
        internalWidth: 1280,
        internalHeight: 720,
        outputWidth: 1920,
        outputHeight: 1080,
        requestDepthCopy: () => {},
      },
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
    };
    pass.encode(hifiCtx);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastCoalesced).toBe(true);
    expect(viewports).toEqual([[0, 0, 1280, 720]]);
    expect(scissors).toEqual([[0, 0, 1280, 720]]);

    // 2b. Partial/non-finite targets.internalWidth/Height fall back to ctx.width/height.
    viewports.length = 0;
    scissors.length = 0;
    const partialHifiCtx: HifiFrameContext = {
      ...hifiCtx,
      targets: {
        views: {},
        textures: {},
        internalWidth: 0,
        internalHeight: Number.NaN,
        outputWidth: 1920,
        outputHeight: 1080,
        requestDepthCopy: () => {},
      },
    };
    pass.encode(partialHifiCtx);
    expect(viewports).toEqual([[0, 0, 1920, 1080]]);
    expect(scissors).toEqual([[0, 0, 1920, 1080]]);

    // 3. Standalone draw throw still calls rp.end() and clears colorAttachment.view in finally.
    throwOnDraw = true;
    expect(() => pass.encode(baseCtx)).toThrow('simulated draw throw');
    expect(endCalls).toBe(1);
    const att = (capturedDesc as GPURenderPassDescriptor | null)
      ?.colorAttachments?.[0] as GPURenderPassColorAttachment;
    expect(att?.view).toBeUndefined();

    // 4. Standalone beginRenderPass throw also clears colorAttachment.view without calling rp.end().
    throwOnDraw = false;
    throwOnBegin = true;
    expect(() => pass.encode(baseCtx)).toThrow('simulated beginRenderPass throw');
    expect(endCalls).toBe(1);
    const attAfterBeginThrow = (capturedDesc as GPURenderPassDescriptor | null)
      ?.colorAttachments?.[0] as GPURenderPassColorAttachment;
    expect(attAfterBeginThrow?.view).toBeUndefined();

    pass.destroy();
    pass.destroy();
    expect(destroyedBuffers).toEqual(['weather-terminator-uniforms']);
  });

  it('compiles hardware shader-f16 with hue-preserving HDR cap, freezes reducedMotion 0-byte, applies standalone 5-arg viewport, clears view on rp.end throw, and skips Option B glass bays', async () => {
    expect(TERMINATOR_WEATHER_SHADER_WGSL).toBe(buildTerminatorWeatherShaderWgsl(false));
    expect(TERMINATOR_WEATHER_SHADER_F16_WGSL).toBe(buildTerminatorWeatherShaderWgsl(true));
    expect(TERMINATOR_WEATHER_SHADER_WGSL).not.toContain('enable f16;');
    expect(TERMINATOR_WEATHER_SHADER_WGSL).toContain('alias twf16 = f32;');
    expect(TERMINATOR_WEATHER_SHADER_F16_WGSL).toContain('enable f16;');
    expect(TERMINATOR_WEATHER_SHADER_F16_WGSL).toContain('alias twf16 = f16;');
    expect(TERMINATOR_WEATHER_SHADER_F16_WGSL).toContain('alias twvec3 = vec3<f16>;');
    expect(TERMINATOR_WEATHER_HDR_CAP).toBeCloseTo(2.6, 5);
    for (const wgsl of [TERMINATOR_WEATHER_SHADER_WGSL, TERMINATOR_WEATHER_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn twClampHdr(');
      expect(wgsl).not.toContain('pow(');
      expect(wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      expect(wgsl).not.toMatch(/\bmeta\s*:/);
      for (const m of wgsl.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }

    // reducedMotion freezes packed uniform wrappedTimeS to exact 0 bytes across advancing timeS.
    const vis = createTerminatorVisualState();
    vis.phase = 'dawn';
    vis.phaseSign = 1;
    vis.mistDensity = 0.6;
    vis.mistHeightM = 60;
    vis.dewGlint = 0.5;
    vis.gustLevel = 0.25;
    const uA = new Float32Array(TERMINATOR_WEATHER_UNIFORM_FLOATS);
    const uB = new Float32Array(TERMINATOR_WEATHER_UNIFORM_FLOATS);
    packTerminatorVisualUniforms(uA, vis, 10, 12.5, 0.375, true);
    packTerminatorVisualUniforms(uB, vis, 10, 9876.5, 0.375, true);
    expect(uA[5]).toBe(0);
    expect(new Uint8Array(uA.buffer)).toEqual(new Uint8Array(uB.buffer));

    // O'Neill Option B 3L+3W band normalization & multi-tile absS(pos) glass-bay honesty.
    const base = testRing();
    const banded = ONEILL_CYLINDER_PRESETS['island-three-banded'];
    const optB: RingSpec = {
      ...base,
      radiusM: banded.radiusM,
      widthM: banded.widthM,
      circumferenceM: banded.circumferenceM,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const optBOdd: RingSpec = { ...optB, bands: 3 };
    const optBDefaulted = { ...optB, bands: undefined } as unknown as RingSpec;
    const optA: RingSpec = { ...optB, bands: 1, generator: 'oneill-habitat-v1' };

    expect(terminatorWeatherOneillBandPairCount(base)).toBe(0);
    expect(terminatorWeatherOneillBandPairCount(optA)).toBe(0);
    expect(terminatorWeatherOneillBandPairCount(optB)).toBe(3);
    expect(terminatorWeatherOneillBandPairCount(optBOdd)).toBe(3);
    expect(terminatorWeatherOneillBandPairCount(optBDefaulted)).toBe(3);

    const posAtNorm = (sNorm: number) => {
      const absSM = sNorm * optB.circumferenceM;
      const ts0 = Math.floor(absSM / TILE_BASE_M);
      return { ts0, s: absSM - ts0 * TILE_BASE_M, u: 0, h: 10 };
    };
    const landPos = posAtNorm(0.083);
    const glassPos = posAtNorm(0.25);
    expect(glassPos.ts0).toBeGreaterThan(10);
    expect(isTerminatorWeatherOnOneillWindow(base, glassPos)).toBe(false);
    expect(isTerminatorWeatherOnOneillWindow(optA, glassPos)).toBe(false);
    expect(isTerminatorWeatherOnOneillWindow(optB, landPos)).toBe(false);
    expect(isTerminatorWeatherOnOneillWindow(optB, glassPos)).toBe(true);
    expect(isTerminatorWeatherOnOneillWindow(optBOdd, glassPos)).toBe(true);
    expect(isTerminatorWeatherOnOneillWindow(optBDefaulted, glassPos)).toBe(true);

    // Hardware shader-f16 compilation, standalone 5-arg viewport, nested try/finally on rp.end throw, Option B skip & destroy reset.
    const codes: string[] = [];
    const makeF16Dev = (hasF16: boolean) =>
      ({
        features: { has: (f: string) => hasF16 && f === 'shader-f16' },
        queue: { writeBuffer: () => {} },
        createShaderModule: (d: { code: string }) => {
          codes.push(d.code);
          return {};
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
      }) as unknown as GPUDevice;

    const pass = createTerminatorWeatherPass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);

    const f16Dev = makeF16Dev(true);
    await pass.init(f16Dev, optB);
    expect(pass.usingF16).toBe(true);
    expect(codes.at(-1)).toBe(TERMINATOR_WEATHER_SHADER_F16_WGSL);
    pass.setDebugOverride({ phase: 'dawn', mistDensity: 0.6, dewGlint: 0.5, gustLevel: 0.2 });

    const stdCalls: string[] = [];
    let endThrow = false;
    let lastDesc: GPURenderPassDescriptor | null = null;
    const stdEnc = {
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        lastDesc = desc;
        return {
          setViewport: (x: number, y: number, w: number, h: number) =>
            stdCalls.push(`vp:${x},${y},${w},${h}`),
          setScissorRect: (x: number, y: number, w: number, h: number) =>
            stdCalls.push(`sc:${x},${y},${w},${h}`),
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => stdCalls.push('draw'),
          end: () => {
            stdCalls.push('end');
            if (endThrow) throw new Error('simulated rp.end throw');
          },
        };
      },
    } as unknown as GPUCommandEncoder;

    // Glass bay -> 0 GPU draws.
    pass.encode({
      device: f16Dev,
      encoder: stdEnc,
      colorView: { id: 'color' } as unknown as GPUTextureView,
      depthView: { id: 'depth' } as unknown as GPUTextureView,
      frameUniforms: { id: 'fu' } as unknown as GPUBuffer,
      width: 1920,
      height: 1080,
      view: { ...glassPos, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 10 } as ViewState,
      origin: { absS: 0, u: 0, h: 0 },
      ring: optB,
      quality: 'high',
      timeS: 10,
      targets: { internalWidth: 960, internalHeight: 540, outputWidth: 1920, outputHeight: 1080 },
    } as unknown as HifiFrameContext);
    expect(pass.lastDrawn).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(stdCalls).toEqual([]);

    // Land strip -> standalone draw with 5-arg internal viewport & f16 active.
    pass.encode({
      device: f16Dev,
      encoder: stdEnc,
      colorView: { id: 'color' } as unknown as GPUTextureView,
      depthView: { id: 'depth' } as unknown as GPUTextureView,
      frameUniforms: { id: 'fu' } as unknown as GPUBuffer,
      width: 1920,
      height: 1080,
      view: { ...landPos, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 10 } as ViewState,
      origin: { absS: 0, u: 0, h: 0 },
      ring: optB,
      quality: 'high',
      timeS: 10,
      targets: { internalWidth: 960, internalHeight: 540, outputWidth: 1920, outputHeight: 1080 },
    } as unknown as HifiFrameContext);
    expect(pass.lastDrawn).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(stdCalls).toEqual(['vp:0,0,960,540', 'sc:0,0,960,540', 'draw', 'end']);

    // Throwing rp.end() still clears #colorAttachment.view via nested try/finally.
    endThrow = true;
    expect(() =>
      pass.encode({
        device: f16Dev,
        encoder: stdEnc,
        colorView: { id: 'color-end-throw' } as unknown as GPUTextureView,
        depthView: { id: 'depth' } as unknown as GPUTextureView,
        frameUniforms: { id: 'fu' } as unknown as GPUBuffer,
        width: 1920,
        height: 1080,
        view: { ...landPos, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 10 } as ViewState,
        origin: { absS: 0, u: 0, h: 0 },
        ring: optB,
        quality: 'high',
        timeS: 10,
      } as unknown as HifiFrameContext),
    ).toThrow(/simulated rp\.end throw/);
    const endAtt = (lastDesc as GPURenderPassDescriptor | null)?.colorAttachments?.[0] as
      | GPURenderPassColorAttachment
      | undefined;
    expect(endAtt?.view).toBeUndefined();

    // destroy() resets usingF16 and lastUsedF16 cleanly.
    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);

    // f32 fallback when shader-f16 is unavailable.
    await pass.init(makeF16Dev(false), base);
    expect(pass.usingF16).toBe(false);
    expect(codes.at(-1)).toBe(TERMINATOR_WEATHER_SHADER_WGSL);
    pass.destroy();
  });
});
