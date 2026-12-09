import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { beforeAll, describe, expect, it } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { TERMINATOR_WEATHER_SHADER_WGSL, TerminatorWeatherPass } from './pass.ts';
import bodyWgsl from './weather-terminator.wgsl?raw';

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  g.GPUBufferUsage ??= { COPY_DST: 8, UNIFORM: 64 };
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
    expect(bodyWgsl).toContain('override TW_HAS_MIST: bool = true;');
    expect(bodyWgsl).toContain('override TW_HAS_DEW: bool = true;');
    expect(bodyWgsl).toContain('override TW_HAS_DUSK_WISP: bool = true;');
    expect(bodyWgsl).toContain('(!TW_HAS_MIST && relLenSq >= 12100.0)');
    expect(bodyWgsl).toContain('var h = vec4<u32>');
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

  it('skips gust-only/zero-haze empty frames and lazily specializes async override pipelines with #initToken cancellation', async () => {
    const ring = testRing();
    const pass = new TerminatorWeatherPass();
    const compiled: Array<{
      constants?: Record<string, number>;
      pipeline: GPURenderPipeline;
    }> = [];
    const deferred: Array<{ resolve: () => void }> = [];
    let deferNonDefault = true;
    let writeBufferCalls = 0;

    const asyncDevice = {
      queue: {
        writeBuffer: () => {
          writeBufferCalls++;
        },
      },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      createRenderPipelineAsync(desc: GPURenderPipelineDescriptor) {
        const constants = desc.fragment?.constants as Record<string, number> | undefined;
        const pipeline = {
          tag: `tw-${compiled.length}`,
          constants,
        } as unknown as GPURenderPipeline;
        compiled.push({ constants, pipeline });
        const isDefault =
          constants?.TW_HAS_MIST === 1 &&
          constants?.TW_HAS_DEW === 1 &&
          constants?.TW_HAS_DUSK_WISP === 1;
        if (!deferNonDefault || isDefault) {
          return Promise.resolve(pipeline);
        }
        return new Promise<GPURenderPipeline>((res) => {
          deferred.push({ resolve: () => res(pipeline) });
        });
      },
    } as unknown as GPUDevice;

    await pass.init(asyncDevice, ring);
    // Only default key=7 (1,1,1) compiled during init.
    expect(compiled).toHaveLength(1);
    expect(compiled[0]?.constants).toEqual({
      TW_HAS_MIST: 1,
      TW_HAS_DEW: 1,
      TW_HAS_DUSK_WISP: 1,
    });

    const usedPipelines: unknown[] = [];
    const makeCtx = (hazeDial = 1): HifiFrameContext =>
      ({
        device: asyncDevice,
        encoder: {
          beginRenderPass: () => ({
            setPipeline: (p: unknown) => usedPipelines.push(p),
            setBindGroup: () => {},
            draw: () => {},
            end: () => {},
          }),
        } as unknown as GPUCommandEncoder,
        colorView: { id: 'c' } as unknown as GPUTextureView,
        depthView: { id: 'd' } as unknown as GPUTextureView,
        frameUniforms: { id: 'fu' } as unknown as GPUBuffer,
        width: 1280,
        height: 720,
        view: { ts0: 0, s: 100, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 10 },
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        quality: 'high',
        timeS: 10,
        artDials: [hazeDial, 1, 1, 1],
      }) as unknown as HifiFrameContext;

    // 1. Gust-only (no mist, no dew) skips uniform upload & draw.
    pass.setDebugOverride({ phase: 'dusk', mistDensity: 0, dewGlint: 0, gustLevel: 0.7 });
    pass.encode(makeCtx(1));
    expect(pass.lastDrawn).toBe(false);
    expect(writeBufferCalls).toBe(0);
    expect(compiled).toHaveLength(1);

    // 2. Mist with artDials.hazeScale == 0 and no dew skips draw.
    pass.setDebugOverride({ phase: 'dusk', mistDensity: 0.7, dewGlint: 0, gustLevel: 0.7 });
    pass.encode(makeCtx(0));
    expect(pass.lastDrawn).toBe(false);
    expect(writeBufferCalls).toBe(0);
    expect(compiled).toHaveLength(1);

    // 3. Dusk calm (key=1: TW_HAS_MIST=1, TW_HAS_DEW=0, TW_HAS_DUSK_WISP=0) warms async once and deduplicates.
    pass.setDebugOverride({ phase: 'dusk', mistDensity: 0.7, dewGlint: 0, gustLevel: 0 });
    pass.encode(makeCtx(1));
    pass.encode(makeCtx(1));
    expect(pass.lastDrawn).toBe(true);
    expect(compiled).toHaveLength(2);
    expect(compiled[1]?.constants).toEqual({
      TW_HAS_MIST: 1,
      TW_HAS_DEW: 0,
      TW_HAS_DUSK_WISP: 0,
    });
    expect(usedPipelines).toEqual([compiled[0]?.pipeline, compiled[0]?.pipeline]);

    deferred.shift()?.resolve();
    await Promise.resolve();
    await Promise.resolve();

    usedPipelines.length = 0;
    pass.encode(makeCtx(1));
    expect(compiled).toHaveLength(2);
    expect(usedPipelines).toEqual([compiled[1]?.pipeline]);

    // 4. Dusk squall (key=5: TW_HAS_MIST=1, TW_HAS_DEW=0, TW_HAS_DUSK_WISP=1) cancelled mid-compile on destroy().
    pass.setDebugOverride({ phase: 'dusk', mistDensity: 0.7, dewGlint: 0, gustLevel: 0.8 });
    pass.encode(makeCtx(1));
    expect(compiled).toHaveLength(3);
    pass.destroy();
    deferred.shift()?.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // 5. Re-init resets spec cache cleanly and switches immediately when sync-resolved.
    deferNonDefault = false;
    await pass.init(asyncDevice, ring);
    pass.setDebugOverride({ phase: 'dawn', mistDensity: 0, dewGlint: 0.75, gustLevel: 0 });
    pass.encode(makeCtx(1));
    await Promise.resolve();
    await Promise.resolve();
    usedPipelines.length = 0;
    pass.encode(makeCtx(1));
    expect(usedPipelines).toHaveLength(1);
    expect(usedPipelines[0]).toBe(compiled[4]?.pipeline);
    expect(compiled[4]?.constants).toEqual({
      TW_HAS_MIST: 0,
      TW_HAS_DEW: 1,
      TW_HAS_DUSK_WISP: 0,
    });
    pass.destroy();
  });
});
