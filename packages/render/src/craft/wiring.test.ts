// Unit tests for PR 2/2 craft telemetry wiring (#331):
// - `Renderer.setCraftState` defers pre-init state, forwards live updates to `CraftPass`, and is safe after `destroy()`.
// - `startRenderWorker` coalesces pre-ready `setCraftState` in `early` and forwards live `setCraftState` messages.
import {
  CRAFT_FLAG,
  type CraftTelemetry,
  PROTOCOL_VERSION,
  type RenderPass,
  type WorkerScope,
} from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { Renderer } from '../frame/renderer.ts';
import { startRenderWorker } from '../worker.ts';
import createCraftPass, { CraftPass } from './pass.ts';

vi.mock('../frame/passes.ts', async () => {
  const filter = await import('../frame/pass-filter.ts');
  const craftPass = await import('./pass.ts');
  return {
    ...filter,
    discoverPasses: () => [{ id: 'craft', module: craftPass }],
  };
});

function stubWebGpuGlobals(): void {
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
  });
  vi.stubGlobal('GPUTextureUsage', {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    STORAGE_BINDING: 8,
    RENDER_ATTACHMENT: 16,
  });
  vi.stubGlobal('GPUMapMode', { READ: 1, WRITE: 2 });
}

function makeTelemetry(overrides: Partial<CraftTelemetry> = {}): CraftTelemetry {
  return {
    tier: 'none',
    mounted: false,
    speedMps: 0,
    velS: 0,
    velU: 0,
    velH: 0,
    altAglM: 0,
    energy: 1,
    boostActive: false,
    overWater: false,
    grounded: true,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
    ...overrides,
  };
}

function makeMockGpu(options: { delayPipelineResolve?: Promise<void> } = {}) {
  const noopPassEncoder = {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setVertexBuffer: vi.fn(),
    setIndexBuffer: vi.fn(),
    draw: vi.fn(),
    drawIndexed: vi.fn(),
    end: vi.fn(),
  };
  const device = {
    limits: {
      maxTextureDimension2D: 8192,
      maxTextureArrayLayers: 256,
      maxBindGroups: 4,
      maxUniformBufferBindingSize: 65536,
      maxStorageBufferBindingSize: 134217728,
      maxBufferSize: 268435456,
      maxComputeWorkgroupStorageSize: 32768,
      maxComputeInvocationsPerWorkgroup: 256,
    },
    features: new Set<string>(),
    lost: new Promise(() => {}),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => null),
    createBindGroupLayout: vi.fn(() => ({})),
    createPipelineLayout: vi.fn(() => ({})),
    createShaderModule: vi.fn(() => ({})),
    createSampler: vi.fn(() => ({})),
    createRenderPipeline: vi.fn(() => ({})),
    createRenderPipelineAsync: vi.fn(async () => {
      await options.delayPipelineResolve;
      return {};
    }),
    createComputePipeline: vi.fn(() => ({})),
    createComputePipelineAsync: vi.fn(async () => ({})),
    createBindGroup: vi.fn(() => ({})),
    createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
    createTexture: vi.fn(() => ({
      width: 64,
      height: 36,
      createView: () => ({}),
      destroy: vi.fn(),
    })),
    createCommandEncoder: vi.fn(() => ({
      beginRenderPass: vi.fn(() => noopPassEncoder),
      beginComputePass: vi.fn(() => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        dispatchWorkgroups: vi.fn(),
        end: vi.fn(),
      })),
      copyTextureToTexture: vi.fn(),
      copyBufferToBuffer: vi.fn(),
      finish: vi.fn(() => ({})),
    })),
    queue: { writeBuffer: vi.fn(), writeTexture: vi.fn(), submit: vi.fn() },
    destroy: vi.fn(),
  };
  const gpu = {
    getPreferredCanvasFormat: () => 'bgra8unorm',
    requestAdapter: async () => ({
      info: { vendor: 'mock', architecture: 'mock', device: 'mock', description: 'mock' },
      features: new Set<string>(),
      limits: device.limits,
      requestDevice: async () => device,
    }),
  };
  return { gpu: gpu as unknown as GPU, device };
}

function makeWorkerScope() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const posted: unknown[] = [];
  const scope = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    postMessage(msg: unknown) {
      posted.push(msg);
    },
    dispatch(type: string, ev: unknown) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
    },
    posted,
  };
  return scope;
}

describe('Renderer.setCraftState & worker craft wiring (#331)', () => {
  beforeEach(() => stubWebGpuGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('applies deferred setCraftState on async pass init, forwards live updates, and ignores post-destroy', async () => {
    const { gpu } = makeMockGpu();
    let craftPass: CraftPass | null = null;
    const renderer = new Renderer({
      gpu,
      size: { width: 128, height: 72 },
      flags: new Set([CRAFT_FLAG]),
      quality: 'high',
      passes: [
        {
          id: 'craft',
          module: {
            flag: CRAFT_FLAG,
            default: () => {
              craftPass = createCraftPass() as CraftPass;
              return craftPass;
            },
          },
        },
      ],
    });

    // Forward before start() / setRing(): stored cleanly and applied when CraftPass initializes.
    renderer.setCraftState(
      makeTelemetry({
        tier: 'flycycle',
        mounted: true,
        speedMps: 42,
        altAglM: 1.5,
        overWater: true,
      }),
    );

    await renderer.start();
    renderer.setRing(debugRing());
    await vi.waitFor(() => expect(craftPass).not.toBeNull());
    const installedPass = craftPass as unknown as CraftPass;
    await vi.waitFor(() => {
      renderer.frame(100);
      expect(installedPass.stats.tier).toBe('flycycle');
      expect(installedPass.stats.active).toBe(true);
    });

    // Live update switches tier to ship without rebuilding passes.
    renderer.setCraftState(
      makeTelemetry({
        tier: 'ship',
        mounted: true,
        speedMps: 900,
        airDensity: 1,
        boostActive: true,
      }),
    );
    renderer.frame(120);
    expect(installedPass.stats.tier).toBe('ship');
    expect(installedPass.stats.drawnFrameVerts).toBe(24);

    renderer.destroy();
    // Safe no-op after destroy().
    renderer.setCraftState(makeTelemetry({ tier: 'suit', boostActive: true }));
  });

  it('coalesces pre-ready setCraftState in worker early queue and applies live worker updates', async () => {
    let releasePipeline!: () => void;
    const delayPipelineResolve = new Promise<void>((r) => {
      releasePipeline = r;
    });
    const { gpu } = makeMockGpu({ delayPipelineResolve });
    vi.stubGlobal('navigator', { gpu });

    const scope = makeWorkerScope();
    const snapCh = new MessageChannel();
    const obsCh = new MessageChannel();
    const installed: RenderPass[] = [];
    const handle = startRenderWorker(scope as unknown as WorkerScope, {
      onPasses(passes) {
        installed.push(...passes);
      },
    });

    const protoSpy = vi.spyOn(CraftPass.prototype, 'setCraftState');
    try {
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {
            width: 128,
            height: 72,
            getContext: () => ({
              configure: vi.fn(),
              getCurrentTexture: () => ({ createView: () => ({}), width: 128, height: 72 }),
            }),
          },
          quality: 'low',
          flags: [CRAFT_FLAG],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: snapCh.port2,
          obs: obsCh.port2,
        },
      });

      // Pre-ready setCraftState messages coalesce cleanly while r.start() awaits device creation.
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'setCraftState',
          ...makeTelemetry({ tier: 'suit', boostActive: true }),
        },
      });
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'setCraftState',
          ...makeTelemetry({ tier: 'flycycle', mounted: true, speedMps: 50, altAglM: 2 }),
        },
      });
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'setRing', spec: debugRing() },
      });

      releasePipeline();
      await vi.waitFor(
        () => {
          expect(scope.posted.some((m) => (m as { type?: string }).type === 'ready')).toBe(true);
        },
        { timeout: 10_000 },
      );
      await vi.waitFor(
        () => {
          expect(installed.some((p) => p.name === 'craft')).toBe(true);
        },
        { timeout: 10_000 },
      );

      expect(protoSpy).toHaveBeenCalledTimes(1);

      const craft = installed.find((p): p is CraftPass => p.name === 'craft') as CraftPass;

      await vi.waitFor(() => {
        handle.renderer?.frame(200);
        expect(craft.stats.tier).toBe('flycycle');
      });

      // Live message after ready routes directly to Renderer.setCraftState -> CraftPass.
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'setCraftState',
          ...makeTelemetry({ tier: 'ship', mounted: true, speedMps: 850, boostActive: true }),
        },
      });
      expect(protoSpy).toHaveBeenCalledTimes(2);
      handle.renderer?.frame(220);
      expect(craft.stats.tier).toBe('ship');
    } finally {
      protoSpy.mockRestore();
      handle.stop();
      snapCh.port1.close();
      snapCh.port2.close();
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });

  it('forwards setCraftLookaheadState with enabled=true only when ?flags=craft is active (#1101)', async () => {
    const runWithFlags = async (flags: Set<string>): Promise<boolean[]> => {
      const { gpu } = makeMockGpu();
      const receivedEnabled: boolean[] = [];
      const mockTerrain: RenderPass & {
        setCraftLookaheadState(state: CraftTelemetry, enabled: boolean): void;
      } = {
        name: 'terrain-mock',
        order: 200,
        async init() {},
        setRing() {},
        encode() {},
        destroy() {},
        setCraftLookaheadState(_state, enabled) {
          receivedEnabled.push(enabled);
        },
      };
      const renderer = new Renderer({
        gpu,
        size: { width: 128, height: 72 },
        quality: 'low',
        flags,
        passes: [{ id: 'terrain-mock', module: { default: () => mockTerrain } }],
      });
      await renderer.start();
      renderer.setRing(debugRing());
      await vi.waitFor(() => {
        expect(renderer.stats.passes).toContain('terrain-mock');
      });
      renderer.setCraftState(makeTelemetry({ tier: 'flycycle', mounted: true, velS: 80 }));
      renderer.destroy();
      return receivedEnabled;
    };

    expect(await runWithFlags(new Set())).toEqual([false]);
    expect(await runWithFlags(new Set([CRAFT_FLAG]))).toEqual([true]);
  });

  it('sizes coalesced sharedColorPass viewport/scissor from internal targets and clears attachment view (#1291)', async () => {
    const { device } = makeMockGpu();
    const pass = new CraftPass();
    await pass.init(device as unknown as GPUDevice, debugRing());
    pass.setCraftState(
      makeTelemetry({ tier: 'ship', mounted: true, speedMps: 600, boostActive: true }),
    );

    const setViewport = vi.fn();
    const setScissorRect = vi.fn();
    const sharedEncoder = {
      setViewport,
      setScissorRect,
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    const baseCtx: HifiFrameContext = {
      frame: 1,
      timeS: 1.0,
      width: 1920,
      height: 1080,
      quality: 'high',
      ring: debugRing(),
      view: {
        ts0: 0,
        s: 0,
        u: 0,
        h: 50,
        fwd: new Float64Array([1, 0, 0]),
        up: new Float64Array([0, 0, 1]),
        right: new Float64Array([0, 1, 0]),
        fovYRad: 1,
      },
      flags: new Set([CRAFT_FLAG]),
      encoder: device.createCommandEncoder() as unknown as GPUCommandEncoder,
      colorView: { label: 'swap' } as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
      targets: { internalWidth: 960, internalHeight: 540 } as HifiFrameContext['targets'],
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    expect(setViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
    expect(setScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
    expect(pass.stats.coalesced).toBe(true);

    // Without optional viewport/scissor methods on encoder, encoding does not throw.
    const minimalEncoder = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    pass.encode({
      ...baseCtx,
      timeS: 1.016,
      sharedColorPass: { encoder: minimalEncoder, hasDepth: false },
      targets: undefined,
    } as unknown as HifiFrameContext);
    expect(minimalEncoder.draw).toHaveBeenCalled();

    // Standalone pass clears cached attachment view after encoding (even when draw throws).
    const throwingRp = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(() => {
        throw new Error('draw failure');
      }),
      end: vi.fn(),
    };
    let capturedDesc: GPURenderPassDescriptor | undefined;
    const standaloneEncoder = {
      beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
        capturedDesc = desc;
        return throwingRp;
      }),
    } as unknown as GPUCommandEncoder;
    expect(() =>
      pass.encode({
        ...baseCtx,
        timeS: 1.032,
        encoder: standaloneEncoder,
        sharedColorPass: undefined,
        targets: undefined,
      } as unknown as HifiFrameContext),
    ).toThrow('draw failure');
    expect(throwingRp.end).toHaveBeenCalledTimes(1);
    const firstAttachment = capturedDesc?.colorAttachments
      ? Array.from(capturedDesc.colorAttachments)[0]
      : undefined;
    expect(firstAttachment?.view).toBeUndefined();

    pass.destroy();
  });
});
