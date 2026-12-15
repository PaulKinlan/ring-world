import { CRAFT_FLAG, PASS_ORDER } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import createCraftPass, {
  buildCraftShaderWgsl,
  CRAFT_PASS_ORDER,
  CRAFT_SHADER_F16_WGSL,
  CRAFT_SHADER_WGSL,
  CraftPass,
  defaultCraftTelemetry,
  flag,
} from './pass.ts';

function stubWebGpuGlobals(): void {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
    UNIFORM: 0x40,
    STORAGE: 0x80,
    COPY_DST: 0x08,
  });
}

function makeMockDevice(options: { failSecondBuffer?: boolean; useF16?: boolean } = {}) {
  const destroyedBuffers: string[] = [];
  let bufIndex = 0;
  let asyncSpecCount = 0;
  const rpEncoder = {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
    end: vi.fn(),
  };
  const sharedEncoder = {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
  };

  const device = {
    features: new Set<string>(options.useF16 ? ['shader-f16'] : []),
    createShaderModule: vi.fn(() => ({})),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createRenderPipeline: vi.fn(() => ({ tag: 'sync' })),
    createRenderPipelineAsync: vi.fn(async (desc: { label?: string }) => {
      if (desc.label?.includes('-s')) {
        asyncSpecCount++;
      }
      return { label: desc.label ?? 'pipe' };
    }),
    createBindGroup: vi.fn(() => ({})),
    createBuffer: vi.fn((desc: { label?: string }) => {
      bufIndex++;
      if (options.failSecondBuffer && bufIndex === 2) {
        throw new Error('simulated trail buffer OOM');
      }
      const label = desc.label ?? `buf-${bufIndex}`;
      return {
        destroy: vi.fn(() => {
          destroyedBuffers.push(label);
        }),
      };
    }),
    queue: { writeBuffer: vi.fn() },
  };

  return {
    device: device as unknown as GPUDevice,
    raw: device,
    rpEncoder,
    sharedEncoder,
    destroyedBuffers,
    get asyncSpecCount() {
      return asyncSpecCount;
    },
  };
}

function makeCtx(
  rpEncoder: ReturnType<typeof makeMockDevice>['rpEncoder'],
  overrides: Partial<HifiFrameContext> = {},
): HifiFrameContext {
  return {
    device: {} as GPUDevice,
    encoder: {
      beginRenderPass: vi.fn(() => rpEncoder),
    } as unknown as GPUCommandEncoder,
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: {} as GPUBuffer,
    view: {
      ts0: 0,
      s: 120,
      u: 0,
      h: 120,
      yaw: 0,
      pitch: 0,
      fovRad: 1.15,
      timeS: 1,
      prevTs0: 0,
      prevS: 120,
      prevU: 0,
      prevH: 120,
      tick: 1,
      tickTimeMs: 0,
    },
    origin: { ts0: 0, s: 120, u: 0, h: 120 },
    ring: debugRing(),
    timeS: 1,
    quality: 'high',
    width: 1280,
    height: 720,
    ...overrides,
  } as HifiFrameContext;
}

describe('CraftPass discovery, pre-writeBuffer guards, coalescing, and lifecycle', () => {
  beforeEach(() => stubWebGpuGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('auto-discovers behind ?flags=craft and composes both f32 and f16 WGSL variants', () => {
    const all = [{ id: 'craft', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'craft');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(CRAFT_FLAG);
    expect(flag).toBe(CRAFT_FLAG);
    expect(CRAFT_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(CRAFT_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft')).toBe(false);
    expect(enabledPasses(all, new Set([CRAFT_FLAG])).some((p) => p.id === 'craft')).toBe(true);
    expect(buildCraftShaderWgsl(false)).toBe(CRAFT_SHADER_WGSL);
    expect(buildCraftShaderWgsl(true)).toBe(CRAFT_SHADER_F16_WGSL);
    expect(CRAFT_SHADER_F16_WGSL).toContain('enable f16;');
    expect(CRAFT_SHADER_WGSL).toContain('fn vsFrame');
    expect(CRAFT_SHADER_WGSL).toContain('fn fsFrame');
    expect(CRAFT_SHADER_WGSL).toContain('fn fsTrail');
  });

  it('skips missing targets, depth-attached or encoderless sharedColorPass, and bad encoders before writing buffers', async () => {
    const mock = makeMockDevice({ useF16: true });
    const pass = createCraftPass() as CraftPass;
    await pass.init(mock.device, debugRing());
    expect(pass.usingF16).toBe(true);

    const telemetry = defaultCraftTelemetry();
    telemetry.tier = 'ship';
    telemetry.mounted = true;
    telemetry.speedMps = 420;
    telemetry.altAglM = 120;
    telemetry.boostActive = true;
    pass.setCraftState(telemetry);

    // 1. Missing uncoalesced colorView and non-coalescible sharedColorPass variants do zero GPU work.
    pass.encode(
      makeCtx(mock.rpEncoder, {
        colorView: undefined as unknown as GPUTextureView,
        sharedColorPass: undefined,
      }),
    );
    pass.encode(
      makeCtx(mock.rpEncoder, {
        colorView: undefined as unknown as GPUTextureView,
        sharedColorPass: {
          encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: true,
        },
      }),
    );
    pass.encode(
      makeCtx(mock.rpEncoder, {
        colorView: undefined as unknown as GPUTextureView,
        sharedColorPass: {
          encoder: undefined as unknown as GPURenderPassEncoder,
          hasDepth: false,
        },
      }),
    );
    pass.encode(
      makeCtx(mock.rpEncoder, {
        encoder: {} as unknown as GPUCommandEncoder,
        sharedColorPass: undefined,
      }),
    );
    pass.encode(
      makeCtx(mock.rpEncoder, {
        frameUniforms: undefined as unknown as GPUBuffer,
      }),
    );
    pass.encode(makeCtx(mock.rpEncoder, { width: 0, height: 720 }));

    expect(mock.raw.queue.writeBuffer).not.toHaveBeenCalled();
    expect(mock.raw.createBindGroup).not.toHaveBeenCalled();
    expect(mock.asyncSpecCount).toBe(0);
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.stats.active).toBe(false);
    expect(pass.stats.drawnFrameVerts).toBe(0);
    expect(pass.stats.drawnTrails).toBe(0);
    expect(pass.stats.coalesced).toBe(false);

    // 2. Depthless sharedColorPass coalesces and respects valid targets fallback.
    pass.encode(
      makeCtx(mock.rpEncoder, {
        colorView: undefined as unknown as GPUTextureView,
        targets: {
          internalWidth: 0,
          internalHeight: Number.NaN,
          outputWidth: 1280,
          outputHeight: 720,
        } as unknown as HifiFrameContext['targets'],
        sharedColorPass: {
          encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: false,
        },
      }),
    );
    expect(pass.stats.active).toBe(true);
    expect(pass.stats.coalesced).toBe(true);
    expect(pass.stats.drawnFrameVerts).toBeGreaterThan(0);
    expect(mock.sharedEncoder.setViewport).toHaveBeenCalledWith(0, 0, 1280, 720, 0, 1);
    expect(mock.sharedEncoder.setScissorRect).toHaveBeenCalledWith(0, 0, 1280, 720);

    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    pass.destroy();
  });

  it('clears standalone color attachment on draw failure, rolls back OOM buffer creation, and destroys idempotently', async () => {
    const oomMock = makeMockDevice({ failSecondBuffer: true });
    const failPass = new CraftPass();
    await expect(failPass.init(oomMock.device, debugRing())).rejects.toThrow(
      'simulated trail buffer OOM',
    );
    expect(oomMock.destroyedBuffers).toEqual(['craft.params']);

    const mock = makeMockDevice();
    let capturedDesc: GPURenderPassDescriptor | undefined;
    mock.rpEncoder.draw.mockImplementation(() => {
      throw new Error('simulated craft draw error');
    });
    const encoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return mock.rpEncoder;
      }),
    } as unknown as GPUCommandEncoder;

    const pass = new CraftPass();
    await pass.init(mock.device, debugRing());
    const telemetry = defaultCraftTelemetry();
    telemetry.tier = 'ship';
    telemetry.mounted = true;
    telemetry.speedMps = 180;
    pass.setCraftState(telemetry);

    expect(() =>
      pass.encode(
        makeCtx(mock.rpEncoder, {
          encoder,
          sharedColorPass: undefined,
          targets: {
            internalWidth: 960,
            internalHeight: 540,
            outputWidth: 1280,
            outputHeight: 720,
          } as unknown as HifiFrameContext['targets'],
        }),
      ),
    ).toThrow('simulated craft draw error');
    expect(mock.rpEncoder.setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(mock.rpEncoder.end).toHaveBeenCalledTimes(1);
    expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();

    expect(() => pass.destroy()).not.toThrow();
    expect(() => pass.destroy()).not.toThrow();
    expect(mock.destroyedBuffers).toEqual(['craft.params', 'craft.trails']);
  });

  it('defers zero-motion and reactive passes cleanly after sharedColorPass while skipping stationary motion (#6280)', async () => {
    expect(CRAFT_SHADER_WGSL).toContain('fn fsFrameMotion(');
    expect(CRAFT_SHADER_WGSL).toContain('fn fsFrameReactive(');
    expect(CRAFT_SHADER_WGSL).toContain('fn fsTrailReactive(');
    expect(CRAFT_SHADER_F16_WGSL).toContain('fn fsFrameMotion(');

    const mock = makeMockDevice();
    const passLabels: string[] = [];
    const motionEncoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        passLabels.push(desc.label ?? '');
        return mock.rpEncoder;
      }),
    } as unknown as GPUCommandEncoder;
    // Sync fallback path so pass resolves lazy pipelines synchronously for unit test verification.
    (mock.device as unknown as { createRenderPipelineAsync?: unknown }).createRenderPipelineAsync =
      undefined;
    (mock.device as unknown as { createRenderPipeline?: unknown }).createRenderPipeline = vi.fn(
      () => ({ tag: 'sync' }),
    );

    const ring = debugRing();
    const pass = new CraftPass();
    await pass.init(mock.device, ring);
    const telemetry = defaultCraftTelemetry();
    telemetry.tier = 'ship';
    telemetry.mounted = true;
    telemetry.speedMps = 450;
    telemetry.altAglM = 120;
    telemetry.boostActive = true;
    pass.setCraftState(telemetry);

    const motionView = { id: 'motion' } as unknown as GPUTextureView;
    const reactiveView = { id: 'reactive' } as unknown as GPUTextureView;
    const mkFlightCtx = (s: number, seq: number, includeReactive: boolean) =>
      makeCtx(mock.rpEncoder, {
        ring,
        encoder: motionEncoder,
        timeS: 1 + seq * 0.016,
        frameSeq: seq,
        view: {
          ts0: 0,
          s,
          u: 0,
          h: 120,
          yaw: 0,
          pitch: 0,
          fovRad: 1.15,
          timeS: 1 + seq * 0.016,
          prevTs0: 0,
          prevS: s,
          prevU: 0,
          prevH: 120,
          tick: seq,
          tickTimeMs: 0,
        },
        sharedColorPass: {
          encoder: mock.sharedEncoder as unknown as GPURenderPassEncoder,
          hasDepth: false,
        },
        targets: {
          internalWidth: 1280,
          internalHeight: 720,
          views: { motion: motionView },
        } as unknown as HifiFrameContext['targets'],
        ...(includeReactive ? { reactiveView } : {}),
      } as Partial<HifiFrameContext>);

    // 1. Frame 1 (initial) inside coalesced pass: encode emits 0 extra render passes; encodeMotionReactive writes craft.motion only.
    const ctx1 = mkFlightCtx(120, 1, false);
    pass.encode(ctx1);
    expect(pass.stats.coalesced).toBe(true);
    expect(passLabels).toEqual([]);
    pass.encodeMotionReactive(ctx1);
    expect(passLabels).toEqual(['craft.motion']);
    // Second call on same frameSeq is idempotent no-op.
    pass.encodeMotionReactive(ctx1);
    expect(passLabels).toEqual(['craft.motion']);

    // 2. Frame 2 stationary without reactiveView -> 0 motion/reactive passes.
    passLabels.length = 0;
    const ctx2 = mkFlightCtx(120, 2, false);
    pass.encode(ctx2);
    pass.encodeMotionReactive(ctx2);
    expect(passLabels).toEqual([]);

    // 3. Frame 3 moving + reactiveView -> both craft.motion and craft.reactive run.
    passLabels.length = 0;
    const ctx3 = mkFlightCtx(270, 3, true);
    pass.encode(ctx3);
    pass.encodeMotionReactive(ctx3);
    expect(passLabels).toEqual(['craft.motion', 'craft.reactive']);

    // 4. External 3D model replacement suppresses frame hull (drawnFrameVerts=0): skips craft.motion while trails keep craft.reactive.
    passLabels.length = 0;
    pass.setExternalModelTier('ship', true);
    const ctx4 = mkFlightCtx(420, 4, true);
    pass.encode(ctx4);
    expect(pass.stats.drawnFrameVerts).toBe(0);
    expect(pass.stats.drawnTrails).toBeGreaterThan(0);
    pass.encodeMotionReactive(ctx4);
    expect(passLabels).toEqual(['craft.reactive']);

    pass.destroy();
  });
});
