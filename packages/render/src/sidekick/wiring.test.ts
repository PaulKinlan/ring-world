// Unit tests for lazy sidekick render pass discovery & worker message wiring (#5766):
// - Registers `src/sidekick/pass.ts` strictly opt-in behind `?flags=sidekick` (0 bytes on bare `/`).
// - `Renderer.setSidekickState` buffers pre-init updates (multi-drone upsert/remove), forwards live updates,
//   clears on ring swap, and safely ignores calls after `destroy()`.
// - `startRenderWorker` coalesces pre-ready `setSidekickState` in `early` and forwards live worker messages.
import {
  PROTOCOL_VERSION,
  type RenderPass,
  type SidekickRenderState,
  type WorkerScope,
} from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledLazyPasses } from '../frame/pass-filter.ts';
import * as lazyModule from '../frame/passes-lazy.ts';
import { Renderer } from '../frame/renderer.ts';
import { startRenderWorker } from '../worker.ts';
import * as sidekickPassMod from './pass.ts';
import { SidekickDronePass } from './pass.ts';
import { SIDEKICK_FLAG } from './types.ts';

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

function makeDroneState(
  sidekick: string,
  overrides: Partial<SidekickRenderState> = {},
): SidekickRenderState {
  return {
    sidekick,
    pose: { pos: { ts0: 0, s: 12, u: 0, h: 10 }, look: { yaw: 0.25, pitch: 0 } },
    mode: 'fly',
    work: 'idle',
    status: 'running',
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
  return { gpu: gpu as unknown as GPU };
}

function makeWorkerScope() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const posted: unknown[] = [];
  return {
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
}

describe('Renderer.setSidekickState & worker sidekick wiring (#5766)', () => {
  beforeEach(() => stubWebGpuGlobals());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('registers sidekick opt-in metadata without touching bare boot passes', async () => {
    const entries = lazyModule.discoverLazyPasses();
    expect(lazyModule.PASS_METADATA.sidekick).toEqual({ flag: SIDEKICK_FLAG });
    expect(lazyModule.DEFAULT_BOOT_PASS_IDS).not.toContain('sidekick');

    const bare = enabledLazyPasses(entries, new Set(['render-terrain']), {
      ends: 'rim',
      bands: 1,
    });
    expect(bare.some((e) => e.id === 'sidekick')).toBe(false);

    const enabled = enabledLazyPasses(entries, new Set([SIDEKICK_FLAG]), {
      ends: 'rim',
      bands: 1,
    });
    expect(enabled.map((e) => e.id)).toContain('sidekick');
    const sidekickEntry = enabled.find((e) => e.id === 'sidekick');
    const loaded = await sidekickEntry?.load();
    expect(loaded?.flag).toBe(SIDEKICK_FLAG);
    expect(typeof loaded?.default).toBe('function');
  });

  it('buffers pre-init sidekick updates, applies live updates, clears on ring swap, and ignores post-destroy', async () => {
    const { gpu } = makeMockGpu();
    let mountedPass: SidekickDronePass | null = null;
    const renderer = new Renderer({
      gpu,
      size: { width: 128, height: 72 },
      flags: new Set([SIDEKICK_FLAG]),
      quality: 'high',
      lazyPasses: [
        {
          id: 'sidekick',
          meta: { flag: SIDEKICK_FLAG },
          load: async () => ({
            flag: SIDEKICK_FLAG,
            default: () => {
              mountedPass = sidekickPassMod.createSidekickDronePass({ quality: 'high' });
              return mountedPass;
            },
          }),
        },
      ],
    });

    // Multi-drone pre-init buffer: alice upserted then removed, bob + carol retained.
    renderer.setSidekickState({ state: makeDroneState('alice:1') });
    renderer.setSidekickState({
      state: makeDroneState('bob:1', {
        mode: 'walk',
        work: 'dig',
        workPos: { ts0: 0, s: 13, u: 0, h: 9.8 },
      }),
    });
    renderer.setSidekickState({ state: makeDroneState('carol:1', { work: 'survey' }) });
    renderer.setSidekickState({ state: null, sidekick: 'alice:1' });

    await renderer.start();
    const ring1 = debugRing();
    renderer.setRing(ring1);
    await vi.waitFor(() => expect(mountedPass).not.toBeNull());
    const pass = mountedPass as unknown as SidekickDronePass;
    await vi.waitFor(() => expect(pass.trackCount).toBe(2));

    renderer.frame(100);
    expect(pass.stats.drones).toBe(2);

    // Live update switches bob to survey and removes carol cleanly.
    renderer.setSidekickState({ state: makeDroneState('bob:1', { mode: 'fly', work: 'survey' }) });
    renderer.setSidekickState({ state: null, sidekick: 'carol:1' });
    expect(pass.trackCount).toBe(1);
    renderer.frame(120);
    expect(pass.stats.drones).toBe(1);
    expect(pass.stats.sparkCount).toBe(0);

    // Switching ring clears stale sidekick drones cleanly.
    renderer.setRing({ ...ring1, seed: ring1.seed + 1n });
    expect(pass.trackCount).toBe(0);

    renderer.destroy();
    renderer.setSidekickState({ state: makeDroneState('after-destroy:1') });
    expect(pass.trackCount).toBe(0);
  });

  it('coalesces pre-ready setSidekickState in worker early queue and dispatches live messages', async () => {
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
    const protoSpy = vi.spyOn(SidekickDronePass.prototype, 'setSidekickState');
    const handle = startRenderWorker(scope as unknown as WorkerScope, {
      onPasses(passes) {
        installed.push(...passes);
      },
    });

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
          flags: [SIDEKICK_FLAG],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: snapCh.port2,
          obs: obsCh.port2,
        },
      });

      // Stale drone before setRing must be cleared; later multi-drone updates coalesce per sidekick id.
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'setSidekickState',
          state: makeDroneState('stale:0'),
        },
      });
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'setRing', spec: debugRing() },
      });
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'setSidekickState',
          state: makeDroneState('alice:1', { work: 'travel' }),
        },
      });
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'setSidekickState',
          state: makeDroneState('bob:1', { mode: 'walk', work: 'dig' }),
        },
      });
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'setSidekickState',
          state: makeDroneState('alice:1', { work: 'survey' }),
        },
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
          expect(installed.some((p) => p.name === 'sidekick')).toBe(true);
        },
        { timeout: 10_000 },
      );

      // Coalesced early updates replay exactly alice:1 (latest 'survey') and bob:1 ('dig'), never stale:0.
      expect(protoSpy).toHaveBeenCalledTimes(2);
      const sidekickPass = installed.find(
        (p): p is SidekickDronePass => p.name === 'sidekick',
      ) as SidekickDronePass;
      expect(sidekickPass.trackCount).toBe(2);

      // Live clear message clears all active drones.
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'setSidekickState', state: null },
      });
      expect(protoSpy).toHaveBeenCalledTimes(3);
      expect(sidekickPass.trackCount).toBe(0);
    } finally {
      handle.stop();
      snapCh.port1.close();
      snapCh.port2.close();
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });

  it('keeps sidekick pass unloaded and handles setSidekickState as safe no-op when flag is off', async () => {
    const { gpu } = makeMockGpu();
    vi.stubGlobal('navigator', { gpu });
    const protoSpy = vi.spyOn(SidekickDronePass.prototype, 'setSidekickState');

    const scope = makeWorkerScope();
    const snapCh = new MessageChannel();
    const obsCh = new MessageChannel();
    const installed: RenderPass[] = [];
    const handle = startRenderWorker(scope as unknown as WorkerScope, {
      onPasses(passes) {
        installed.push(...passes);
      },
    });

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
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: snapCh.port2,
          obs: obsCh.port2,
        },
      });
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'setRing', spec: debugRing() },
      });
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'setSidekickState', state: makeDroneState('idle:0') },
      });

      await vi.waitFor(
        () => {
          expect(scope.posted.some((m) => (m as { type?: string }).type === 'ready')).toBe(true);
        },
        { timeout: 10_000 },
      );

      expect(protoSpy).not.toHaveBeenCalled();
      expect(installed.some((p) => p.name === 'sidekick')).toBe(false);
    } finally {
      handle.stop();
      snapCh.port1.close();
      snapCh.port2.close();
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });
});
