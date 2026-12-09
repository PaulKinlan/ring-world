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
});
