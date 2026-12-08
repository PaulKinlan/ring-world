import type { RingSpec } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SkyDelightersPass } from './pass.ts';

const MOCK_GPU_SHADER_STAGE = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
const MOCK_GPU_BUFFER_USAGE = { UNIFORM: 64, COPY_DST: 8 };

function makeMockGpu() {
  const destroyed: string[] = [];
  const draws: Array<{ vertexCount: number; instanceCount?: number }> = [];
  const scissors: Array<[number, number, number, number]> = [];
  let passBegins = 0;
  let passEnds = 0;
  let sharedEnds = 0;

  const makePassEncoder = (isShared: boolean) =>
    ({
      setScissorRect: vi.fn((x: number, y: number, w: number, h: number) => {
        scissors.push([x, y, w, h]);
      }),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn((vertexCount: number, instanceCount?: number) => {
        draws.push({ vertexCount, instanceCount });
      }),
      end: vi.fn(() => {
        if (isShared) sharedEnds++;
        else passEnds++;
      }),
    }) as unknown as GPURenderPassEncoder;

  const device = {
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createBuffer: vi.fn((desc: { label?: string }) => ({
      destroy: () => destroyed.push(desc.label ?? 'buf'),
    })),
    queue: { writeBuffer: vi.fn() },
  } as unknown as GPUDevice;

  const makeCtx = (
    overrides: { yaw?: number; pitch?: number; sharedHasDepth?: boolean; useShared?: boolean } = {},
  ) => {
    const sharedEncoder = makePassEncoder(true);
    const encoder = {
      beginRenderPass: vi.fn(() => {
        passBegins++;
        return makePassEncoder(false);
      }),
    } as unknown as GPUCommandEncoder;
    const ctx: HifiFrameContext = {
      device,
      encoder,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      width: 1920,
      height: 1080,
      quality: 'high',
      timeS: 10,
      dtS: 1 / 60,
      frameIndex: 1,
      origin: { absS: 0, ts0: 0, s: 0, u: 0, h: 0 },
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: 10,
        yaw: overrides.yaw ?? 0,
        pitch: overrides.pitch ?? Math.PI * 0.45,
        fovRad: 1.2,
        timeS: 10,
      },
      ring: debugRing(),
      ...(overrides.useShared
        ? {
            sharedColorPass: {
              encoder: sharedEncoder,
              hasDepth: overrides.sharedHasDepth ?? true,
            },
          }
        : {}),
    } as unknown as HifiFrameContext;
    return { ctx, sharedEncoder };
  };

  return {
    device,
    destroyed,
    draws,
    scissors,
    getPassCounts: () => ({ passBegins, passEnds, sharedEnds }),
    makeCtx,
  };
}

function squaresRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 123456789n,
    light: {
      kind: 'squares',
      plates: {
        count: 20,
        plateRadiusM: base.radiusM * 0.28,
        angularLength: Math.PI / 20,
        periodS: 86_400,
        phase: 0,
      },
    },
  };
}

describe('SkyDelightersPass unit lifecycle, culling, scissor, and sharedColorPass', () => {
  beforeEach(() => {
    vi.stubGlobal('GPUShaderStage', MOCK_GPU_SHADER_STAGE);
    vi.stubGlobal('GPUBufferUsage', MOCK_GPU_BUFFER_USAGE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('draws localized instanced quads with clamped scissor rect and reuses sharedColorPass when hasDepth', async () => {
    const gpu = makeMockGpu();
    const pass = new SkyDelightersPass();
    const ring = squaresRing();
    await pass.init(gpu.device, ring);

    // Partial eclipse overhead star visible -> draws localized corona quad (`vertexCount = 6`).
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.2 });
    const standalone = gpu.makeCtx();
    pass.encode(standalone.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(gpu.draws[0]?.vertexCount).toBe(6);
    expect(gpu.draws[0]?.instanceCount).toBeGreaterThanOrEqual(1);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });
    expect(gpu.scissors.length).toBeGreaterThan(0);

    // Coalesced sharedColorPass (hasDepth: true) must NOT begin/end its own render pass.
    const coalesced = gpu.makeCtx({ useShared: true, sharedHasDepth: true });
    pass.encode(coalesced.ctx);
    expect(pass.lastDrawCalls).toBe(1);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 1, passEnds: 1, sharedEnds: 0 });

    // sharedColorPass without depth falls back safely to standalone depth-tested pass.
    const noDepthShared = gpu.makeCtx({ useShared: true, sharedHasDepth: false });
    pass.encode(noDepthShared.ctx);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 2, passEnds: 2, sharedEnds: 0 });

    // Looking straight down culls all active delighters (`0` draws, `0` render passes).
    const down = gpu.makeCtx({ pitch: -Math.PI * 0.45 });
    pass.encode(down.ctx);
    expect(pass.lastDrawCalls).toBe(0);
    expect(gpu.getPassCounts()).toEqual({ passBegins: 2, passEnds: 2, sharedEnds: 0 });

    pass.destroy();
    expect(gpu.destroyed).toContain('sky-delighters-uniforms');
  });
});
