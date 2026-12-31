import {
  PASS_ORDER,
  type RenderPass,
  type ShaderDebugMode,
  type SidekickRenderUpdate,
} from '@arcward/core';
import { obs, stopObs } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  partitionBootSlots,
  partitionStage1Slots,
  STAGE1_BOOT_PASS_IDS,
  STAGE1B_DEFERRED_PASS_IDS,
} from './boot-stages.ts';
import type { LazyPassEntry } from './pass-filter.ts';
import { discoverLazyPasses, enabledLazyPasses } from './passes-lazy.ts';
import { Renderer } from './renderer.ts';

function makeFrameGpu(
  opts: { onDeviceLost?: (trigger: () => void) => void; description?: string } = {},
) {
  const devices: Array<{ device: GPUDevice; triggerLost: () => void }> = [];
  let submits = 0;

  const createDevice = () => {
    let resolveLost!: (info: GPUDeviceLostInfo) => void;
    const lost = new Promise<GPUDeviceLostInfo>((res) => {
      resolveLost = res;
    });
    const device = {
      features: new Set<string>(),
      limits: { maxTextureDimension2D: 4096 },
      lost,
      queue: {
        writeBuffer() {},
        submit() {
          submits++;
        },
      },
      addEventListener() {},
      removeEventListener() {},
      pushErrorScope() {},
      popErrorScope: () => Promise.resolve(null),
      createBuffer(desc: GPUBufferDescriptor) {
        const backing = new ArrayBuffer(Math.max(256, desc.size));
        return {
          label: desc.label ?? '',
          size: desc.size,
          mapAsync: () => Promise.resolve(),
          getMappedRange: () => backing,
          unmap() {},
          destroy() {},
        } as unknown as GPUBuffer;
      },
      createTexture(desc: GPUTextureDescriptor) {
        const sz = desc.size as GPUExtent3DDict;
        return {
          width: sz.width,
          height: sz.height ?? 1,
          createView: () => ({}) as GPUTextureView,
          destroy() {},
        } as unknown as GPUTexture;
      },
      createCommandEncoder() {
        return {
          beginRenderPass: () =>
            ({
              setPipeline() {},
              setBindGroup() {},
              setViewport() {},
              setScissorRect() {},
              draw() {},
              end() {},
            }) as unknown as GPURenderPassEncoder,
          beginComputePass: () => ({ end() {} }) as unknown as GPUComputePassEncoder,
          copyTextureToBuffer() {},
          resolveQuerySet() {},
          copyBufferToBuffer() {},
          finish: () => ({}) as GPUCommandBuffer,
        } as unknown as GPUCommandEncoder;
      },
      createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
      createBindGroup: () => ({}) as GPUBindGroup,
      createShaderModule: () => ({}) as GPUShaderModule,
      createPipelineLayout: () => ({}) as GPUPipelineLayout,
      createRenderPipeline: () => ({}) as GPURenderPipeline,
      createQuerySet: () => ({ destroy() {} }) as unknown as GPUQuerySet,
      destroy() {
        resolveLost({ reason: 'destroyed', message: '' } as GPUDeviceLostInfo);
      },
    } as unknown as GPUDevice;
    const triggerLost = () =>
      resolveLost({ reason: 'unknown', message: 'simulated loss' } as GPUDeviceLostInfo);
    devices.push({ device, triggerLost });
    opts.onDeviceLost?.(triggerLost);
    return device;
  };

  const adapter = {
    features: new Set<string>(),
    limits: { maxTextureDimension2D: 4096 },
    info: {
      vendor: 'test',
      architecture: 'test',
      device: 'test',
      description: opts.description ?? 'test',
    },
    requestDevice: () => Promise.resolve(createDevice()),
  } as unknown as GPUAdapter;

  return {
    gpu: {
      requestAdapter: () => Promise.resolve(adapter),
      getPreferredCanvasFormat: () => 'bgra8unorm',
    } as unknown as GPU,
    devices,
    getSubmits: () => submits,
  };
}

function makePass(
  name: string,
  order: number,
  hooks: {
    init?: () => Promise<void>;
    encode?: () => void;
    destroy?: () => void;
    extra?: Record<string, unknown>;
  } = {},
): RenderPass {
  return {
    name,
    order,
    async init() {
      await hooks.init?.();
    },
    setRing() {},
    encode() {
      hooks.encode?.();
    },
    destroy() {
      hooks.destroy?.();
    },
    ...(hooks.extra ?? {}),
  };
}

describe('Renderer two-stage boot pass splitting (#6353)', () => {
  const prevStage = globalThis.GPUShaderStage;
  const prevBufUsage = globalThis.GPUBufferUsage;
  const prevTexUsage = globalThis.GPUTextureUsage;
  const prevMapMode = globalThis.GPUMapMode;

  beforeEach(() => {
    stopObs();
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { FRAGMENT: 2 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      MAP_READ: 0x0001,
      COPY_SRC: 0x0004,
      COPY_DST: 0x0008,
      UNIFORM: 0x0040,
      QUERY_RESOLVE: 0x0200,
    };
    (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = {
      COPY_SRC: 0x01,
      TEXTURE_BINDING: 0x04,
      RENDER_ATTACHMENT: 0x10,
    };
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = { READ: 1 };
  });

  afterEach(() => {
    stopObs();
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevBufUsage;
    (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = prevTexUsage;
    (globalThis as { GPUMapMode?: unknown }).GPUMapMode = prevMapMode;
  });

  it('partitions real discoverLazyPasses() into <= 8 Frame-1 core passes vs Stage-2 secondary passes', () => {
    const allSlots = discoverLazyPasses();
    const bareFlags = new Set([
      'atmo-hifi',
      'render-sky',
      'render-atmosphere',
      'render-terrain',
      'overview-skirt',
      'render-water',
      'taa',
      'render-trees',
      'render-ground-cover',
      'render-clouds',
      'render-shadows',
      'render-hifi',
      'render-post',
      'fauna',
      'echo-stones',
      'hero-landmarks',
    ]);
    const candidates = enabledLazyPasses(allSlots, bareFlags, debugRing());
    const { stage1, stage2 } = partitionBootSlots(candidates, true);

    expect(stage1.length).toBeLessThanOrEqual(8);
    expect(stage1.map((s) => s.id).sort()).toEqual([
      'atmo-hifi-apply',
      'atmosphere-hifi',
      'hifi-sky',
      'horizon-skirt',
      'post',
      'resolve',
      'terrain',
      'water',
    ]);
    expect(stage2.map((s) => s.id)).toEqual(
      expect.arrayContaining([
        'clouds',
        'echo-stones',
        'fauna',
        'groundcover',
        'hero-landmarks',
        'prepass',
        'shadows',
        'trees',
      ]),
    );

    // M1 fallback flags (atmo-hifi disabled) keep <= 8 Stage-1 core passes too.
    const m1Flags = new Set(bareFlags);
    m1Flags.delete('atmo-hifi');
    const m1Split = partitionBootSlots(enabledLazyPasses(allSlots, m1Flags, debugRing()), true);
    expect(m1Split.stage1.length).toBeLessThanOrEqual(8);
    expect(m1Split.stage1.map((s) => s.id).sort()).toEqual([
      'atmosphere',
      'horizon-skirt',
      'post',
      'resolve',
      'sky',
      'terrain',
      'water',
    ]);

    // Explicit `twoStageBoot: false` or curated non-core test lists mount atomically in Stage 1.
    expect(partitionBootSlots(candidates, false).stage2).toEqual([]);
    expect(partitionBootSlots([{ id: 'custom-a' }, { id: 'custom-b' }], true).stage2).toEqual([]);
    expect(STAGE1_BOOT_PASS_IDS.has('terrain')).toBe(true);
    expect([...STAGE1B_DEFERRED_PASS_IDS].sort()).toEqual(['resolve']);

    const s1Split = partitionStage1Slots(stage1, true);
    expect(s1Split.stage1a.map((s) => s.id).sort()).toEqual([
      'atmo-hifi-apply',
      'atmosphere-hifi',
      'hifi-sky',
      'horizon-skirt',
      'post',
      'terrain',
      'water',
    ]);
    expect(s1Split.stage1b.map((s) => s.id).sort()).toEqual(['resolve']);
    expect(partitionStage1Slots(stage1, false).stage1b).toEqual([]);
    expect(partitionStage1Slots([{ id: 'resolve' }], true).stage1b).toEqual([]);
  });

  it.each([
    { description: 'hardware', workers: 2, publications: [1, 3, 11, 12] },
    { description: 'SwiftShader', workers: 4, publications: [1, 3, 12] },
  ])(
    'mounts vegetation first and limits the $description tail to $workers workers',
    async ({ description, workers, publications }) => {
      const started: string[] = [];
      const ids = [
        'terrain',
        'clouds',
        'trees',
        'shadows',
        'groundcover',
        'weather',
        'fauna',
        'models',
        'building',
        'waterfalls',
        'ecology',
        'reflections',
      ];
      const mounted: number[] = [];
      let releaseVegetation!: () => void;
      let releaseTail!: () => void;
      const vegetation = new Promise<void>((resolve) => {
        releaseVegetation = resolve;
      });
      const tail = new Promise<void>((resolve) => {
        releaseTail = resolve;
      });
      const r = new Renderer({
        size: { width: 64, height: 36 },
        flags: new Set(),
        quality: 'high',
        gpu: makeFrameGpu({ description }).gpu,
        onPasses: (passes) => mounted.push(passes.length),
        lazyPasses: ids.map((id, order) => ({
          id,
          load: async () => ({
            default: () =>
              makePass(id, order, {
                init: async () => {
                  if (id === 'terrain') return;
                  started.push(id);
                  await (id === 'trees' || id === 'groundcover' ? vegetation : tail);
                },
              }),
          }),
        })),
      });
      try {
        await r.start();
        r.setRing(debugRing());
        const settled = r.whenPassesSettled();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(started).toEqual(['trees', 'groundcover']);
        releaseVegetation();
        await new Promise((resolve) => setTimeout(resolve, 0));
        // Shared lighting is ready no later than its consumers, even if discovered later.
        expect(started).toEqual(
          ['trees', 'groundcover', 'shadows', 'clouds', 'weather', 'fauna'].slice(0, workers + 2),
        );
        expect(r.stats.passes).toEqual(['terrain', 'trees', 'groundcover']);
        releaseTail();
        await settled;
        expect(r.stats.passes).toEqual(ids);
        expect(mounted).toEqual(publications);
      } finally {
        releaseVegetation();
        releaseTail();
        r.destroy();
      }
    },
  );

  it('mounts Stage 1, fires onPasses, draws Frame 1 before Stage 2 resolves, then mounts Stage 2 in order with hooks', async () => {
    const fake = makeFrameGpu();
    let releaseStage2!: () => void;
    const stage2Gate = new Promise<void>((res) => {
      releaseStage2 = res;
    });

    const events: string[] = [];
    const onPassesHistory: string[][] = [];
    let shaderDebugMode: ShaderDebugMode | null = null;
    const sidekickUpdates: SidekickRenderUpdate[] = [];
    let stage2LoadCount = 0;

    const lazyPasses: LazyPassEntry[] = [
      {
        id: 'terrain',
        meta: { flag: 'render-terrain' },
        load: async () => ({
          flag: 'render-terrain',
          default: () =>
            makePass('terrain', PASS_ORDER.terrain, {
              init: async () => {
                events.push('init:terrain');
              },
              encode: () => {
                events.push('encode:terrain');
              },
            }),
        }),
      },
      {
        id: 'hifi-sky',
        meta: { flag: 'atmo-hifi' },
        load: async () => ({
          flag: 'atmo-hifi',
          default: () =>
            makePass('hifi-sky', PASS_ORDER.sky, {
              init: async () => {
                events.push('init:hifi-sky');
              },
              encode: () => {
                events.push('encode:hifi-sky');
              },
            }),
        }),
      },
      {
        id: 'water',
        meta: { flag: 'render-water' },
        load: async () => ({
          flag: 'render-water',
          default: () =>
            makePass('water', PASS_ORDER.water, {
              init: async () => {
                events.push('init:water');
              },
              encode: () => {
                events.push('encode:water');
              },
            }),
        }),
      },
      {
        id: 'resolve',
        meta: { flag: 'taa' },
        load: async () => ({
          flag: 'taa',
          default: () =>
            makePass('resolve', PASS_ORDER.resolve, {
              init: async () => {
                events.push('init:resolve');
              },
              encode: () => {
                events.push('encode:resolve');
              },
            }),
        }),
      },
      {
        id: 'trees',
        meta: { flag: 'render-trees' },
        load: async () => {
          stage2LoadCount++;
          await stage2Gate;
          return {
            flag: 'render-trees',
            default: () =>
              makePass('trees', PASS_ORDER.trees, {
                init: async () => {
                  events.push('init:trees');
                },
                encode: () => {
                  events.push('encode:trees');
                },
              }),
          };
        },
      },
      {
        id: 'shader-debug',
        meta: { flag: 'shader-debug' },
        load: async () => ({
          flag: 'shader-debug',
          default: () =>
            makePass('shader-debug', PASS_ORDER.resolve - 5, {
              init: async () => {
                events.push('init:shader-debug');
              },
              encode: () => {
                events.push('encode:shader-debug');
              },
              extra: {
                setMode(mode: ShaderDebugMode) {
                  shaderDebugMode = mode;
                },
                setSplitX() {},
                async requestProbe() {
                  return null;
                },
              },
            }),
        }),
      },
      {
        id: 'sidekick',
        meta: { flag: 'sidekick' },
        load: async () => ({
          flag: 'sidekick',
          default: () =>
            makePass('sidekick', PASS_ORDER.resolve - 1, {
              init: async () => {
                events.push('init:sidekick');
              },
              encode: () => {
                events.push('encode:sidekick');
              },
              extra: {
                setSidekickState(u: SidekickRenderUpdate) {
                  sidekickUpdates.push(u);
                },
              },
            }),
        }),
      },
    ];

    const r = new Renderer({
      size: { width: 64, height: 36 },
      flags: new Set([
        'render-terrain',
        'atmo-hifi',
        'render-water',
        'taa',
        'render-trees',
        'shader-debug',
        'sidekick',
      ]),
      quality: 'high',
      lazyPasses,
      gpu: fake.gpu,
      onPasses(mounted) {
        onPassesHistory.push(mounted.map((p) => p.name));
      },
    });

    try {
      await r.start();
      // Only Stage-1 chunks pre-warmed during start(); Stage-2 loaders stayed untouched.
      expect(stage2LoadCount).toBe(0);

      // Buffer hooks before Stage 2 mounts.
      r.setShaderDebug('normals', 0.5);
      r.setSidekickState({
        state: {
          sidekick: 'sk-1',
          pose: { pos: { ts0: 0, s: 10, u: 0, h: 5 }, look: { yaw: 0, pitch: 0 } },
          mode: 'fly',
          work: 'idle',
          status: 'running',
        },
      });

      const eventSpy = vi.spyOn(obs, 'event');
      const ring = debugRing();
      r.setRing(ring);
      for (let i = 0; i < 10 && onPassesHistory.length === 0; i++) await Promise.resolve();
      expect(onPassesHistory.length).toBe(1);

      // Stage-1A (terrain + sky + water) mounts and fires onPasses immediately so WaterTileTaker
      // is registered on the very first onPasses alongside terrain's jobPool handoff; Stage-1B
      // (`resolve`) and Stage-2 (`trees`/`shader-debug`/`sidekick`) stay deferred (#6555).
      expect(r.stats.passes).toEqual(['hifi-sky', 'terrain', 'water']);
      expect(onPassesHistory[0]).toEqual(['hifi-sky', 'terrain', 'water']);
      expect(stage2LoadCount).toBe(0);

      // Frame 1 executes immediately with Stage-1A passes before Stage-1B / Stage-2 resolve!
      r.frame(16);
      expect(r.firstFrameMs).toBeGreaterThanOrEqual(0);
      expect(events).toContain('encode:terrain');
      expect(events).toContain('encode:hifi-sky');
      expect(events).toContain('encode:water');
      expect(events).not.toContain('encode:resolve');
      expect(events).not.toContain('encode:trees');

      // Kick / await Stage-1B + Stage-2 settlement in order.
      releaseStage2();
      await r.whenPassesSettled();

      // Stage-1B (`resolve`) and Stage-2 passes mounted in canonical PASS_ORDER with pre-buffered hooks.
      expect(r.stats.passes).toEqual([
        'hifi-sky',
        'terrain',
        'trees',
        'water',
        'shader-debug',
        'sidekick',
        'resolve',
      ]);
      expect(onPassesHistory).toHaveLength(4);
      expect(onPassesHistory[1]).toEqual(['hifi-sky', 'terrain', 'water', 'resolve']);
      expect(onPassesHistory[2]).toHaveLength(6);
      expect(onPassesHistory[3]).toEqual(r.stats.passes);
      expect(shaderDebugMode).toBe('normals');
      expect(sidekickUpdates.length).toBeGreaterThanOrEqual(1);

      // One event per stage, including all groups of deferred passes.
      const stageInitEvents = eventSpy.mock.calls
        .filter(([name]) => name === 'render.stage1_init')
        .map(
          ([, data]) => data as { stage: string; totalMs: number; passes: Record<string, number> },
        );
      expect(stageInitEvents.map((e) => e.stage)).toEqual(['stage1a', 'stage1b', 'stage2']);
      expect(Object.keys(stageInitEvents[2]?.passes ?? {}).sort()).toEqual([
        'shader-debug',
        'sidekick',
        'trees',
      ]);
      expect(Object.keys(stageInitEvents[0]?.passes ?? {}).sort()).toEqual([
        'hifi-sky',
        'terrain',
        'water',
      ]);
      expect(Object.keys(stageInitEvents[1]?.passes ?? {}).sort()).toEqual(['resolve']);
      expect(stageInitEvents[0]?.totalMs).toBeGreaterThanOrEqual(0);
      eventSpy.mockRestore();

      // Frame 2 draws Stage 1 + Stage 2 together.
      r.frame(32);
      expect(events).toContain('encode:trees');
    } finally {
      r.destroy();
    }
  });

  it('captureOneShot() awaits pending Stage-2 passes before rendering the capture frame', async () => {
    const fake = makeFrameGpu();
    let releaseStage2!: () => void;
    const stage2Gate = new Promise<void>((res) => {
      releaseStage2 = res;
    });
    let treesEncoded = 0;
    let protectedFrame = false;
    let guardedDraws = 0;

    const r = new Renderer({
      size: { width: 64, height: 36 },
      flags: new Set(['render-terrain', 'render-trees']),
      quality: 'high',
      lazyPasses: [
        {
          id: 'terrain',
          meta: { flag: 'render-terrain' },
          load: async () => ({
            flag: 'render-terrain',
            default: () => makePass('terrain', PASS_ORDER.terrain),
          }),
        },
        {
          id: 'trees',
          meta: { flag: 'render-trees' },
          load: async () => ({
            flag: 'render-trees',
            default: () =>
              makePass('trees', PASS_ORDER.trees, {
                init: async () => {
                  await stage2Gate;
                },
                encode: () => {
                  treesEncoded++;
                  if (protectedFrame) guardedDraws++;
                },
              }),
          }),
        },
      ],
      gpu: fake.gpu,
    });

    try {
      r.setRing(debugRing());
      await r.start();
      expect(r.stats.passes).toEqual(['terrain']);

      let resolved = false;
      const capturePromise = r
        .captureOneShot({ scale: 1 }, (passes) => {
          expect(passes.map((p) => p.name)).toEqual(['terrain', 'trees']);
          protectedFrame = true;
          return () => {
            protectedFrame = false;
          };
        })
        .then((res) => {
          resolved = true;
          return res;
        });

      // Capture must wait while Stage-2 `trees` pass is still initializing.
      for (let i = 0; i < 8; i++) await Promise.resolve();
      expect(resolved).toBe(false);
      expect(treesEncoded).toBe(0);

      releaseStage2();
      const shot = await capturePromise;
      expect(shot.width).toBe(64);
      expect(shot.height).toBe(36);
      expect(guardedDraws).toBe(1);
      expect(protectedFrame).toBe(false);
      expect(treesEncoded).toBe(1);
      expect(r.stats.passes).toEqual(['terrain', 'trees']);
    } finally {
      r.destroy();
    }
  });

  it('cancels in-flight Stage-2 passes cleanly on mid-Stage-2 destroy() and device loss', async () => {
    // 1. Mid-Stage-2 destroy() destroys already-created Stage-2 pass and clears passes cleanly.
    const fakeDestroy = makeFrameGpu();
    let releaseStage2Destroy!: () => void;
    const stage2DestroyGate = new Promise<void>((res) => {
      releaseStage2Destroy = res;
    });
    let destroyedTrees = 0;

    const rDestroy = new Renderer({
      size: { width: 64, height: 36 },
      flags: new Set(['render-terrain', 'render-trees']),
      quality: 'low',
      lazyPasses: [
        {
          id: 'terrain',
          meta: { flag: 'render-terrain' },
          load: async () => ({
            flag: 'render-terrain',
            default: () => makePass('terrain', PASS_ORDER.terrain),
          }),
        },
        {
          id: 'trees',
          meta: { flag: 'render-trees' },
          load: async () => ({
            flag: 'render-trees',
            default: () =>
              makePass('trees', PASS_ORDER.trees, {
                init: async () => {
                  await stage2DestroyGate;
                },
                destroy: () => {
                  destroyedTrees++;
                },
              }),
          }),
        },
      ],
      gpu: fakeDestroy.gpu,
    });

    rDestroy.setRing(debugRing());
    await rDestroy.start();
    expect(rDestroy.stats.passes).toEqual(['terrain']);

    // Wait for Stage-2 timer/kick to start trees.init(), then destroy mid-init.
    await new Promise((res) => setTimeout(res, 50));
    rDestroy.destroy();
    releaseStage2Destroy();
    await rDestroy.whenPassesSettled();
    expect(rDestroy.stats.passes).toEqual([]);
    expect(destroyedTrees).toBe(1);

    // 2. Device loss mid-Stage-2 recovers cleanly and mounts Stage 1 + Stage 2 on recovered device.
    const fakeLoss = makeFrameGpu();
    let lostPhase = true;
    let releaseLostTrees!: () => void;
    const lostTreesGate = new Promise<void>((res) => {
      releaseLostTrees = res;
    });
    let treesOnSecondDevice = 0;

    const rLoss = new Renderer({
      size: { width: 64, height: 36 },
      flags: new Set(['render-terrain', 'render-trees']),
      quality: 'low',
      recoveryRetryDelaysMs: [0],
      lazyPasses: [
        {
          id: 'terrain',
          meta: { flag: 'render-terrain' },
          load: async () => ({
            flag: 'render-terrain',
            default: () => makePass('terrain', PASS_ORDER.terrain),
          }),
        },
        {
          id: 'trees',
          meta: { flag: 'render-trees' },
          load: async () => ({
            flag: 'render-trees',
            default: () =>
              makePass('trees', PASS_ORDER.trees, {
                init: async () => {
                  if (lostPhase) {
                    lostPhase = false;
                    await lostTreesGate;
                  } else {
                    treesOnSecondDevice++;
                  }
                },
              }),
          }),
        },
      ],
      gpu: fakeLoss.gpu,
    });

    try {
      rLoss.setRing(debugRing());
      await rLoss.start();
      await new Promise((res) => setTimeout(res, 50));

      // Trigger device loss while first device's Stage-2 `trees` is awaiting init.
      fakeLoss.devices[0]?.triggerLost();
      releaseLostTrees();

      await vi.waitFor(() => {
        expect(rLoss.stats.recoveries).toBe(1);
        expect(rLoss.stats.passes).toEqual(['terrain', 'trees']);
      });
      expect(fakeLoss.devices).toHaveLength(2);
      expect(treesOnSecondDevice).toBe(1);
    } finally {
      rLoss.destroy();
    }
  });
});
