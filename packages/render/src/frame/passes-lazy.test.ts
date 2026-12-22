import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CRAFT_FLAG,
  type CraftTelemetry,
  type RenderPass,
  type ShaderDebugMode,
  type ShaderDebugProbe,
} from '@arcward/core';
import { flushObs, initObs, stopObs } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { type PassSlot, partitionBootSlots, STAGE1_BOOT_PASS_IDS } from './boot-stages.ts';
import { DEFAULT_PASS_MODULES } from './default-passes.ts';
import {
  CLOSED_CYLINDER_AUTO_FLAGS,
  discoverPasses,
  enabledLazyPasses,
  enabledPasses,
  type LazyPassEntry,
  type PassModule,
} from './passes.ts';
import {
  DEFAULT_BOOT_PASS_IDS,
  discoverLazyPasses,
  LazyEcology,
  loadEnabledPasses,
  PASS_METADATA,
  STAGE1_DEFAULT_PASS_IDS,
  STAGE2_HIFI_PASS_IDS,
  STAGE2_WORLD_PASS_IDS,
} from './passes-lazy.ts';
import { Renderer } from './renderer.ts';
import { STAGE2_HIFI_PASS_MODULES } from './stage2-hifi-passes.ts';
import { STAGE2_WORLD_PASS_MODULES } from './stage2-world-passes.ts';

const BARE_ROOT_RENDER_FLAGS = new Set<string>([
  'render-sky',
  'render-atmosphere',
  'render-terrain',
  'render-hifi',
  'atmo-hifi',
  'surfaces',
  'render-shadows',
  'render-water',
  'render-reflections',
  'render-trees',
  'render-ground-cover',
  'render-clouds',
  'render-ambient',
  'micro-life',
  'render-waterfalls',
  'overview-skirt',
  'sky-delighters',
  'taa',
  'render-post',
  'craft',
  'digging',
  'world-markings',
  'building',
]);

function makeFakeGpu(): GPU {
  const device = {
    features: new Set<string>(),
    limits: { maxTextureDimension2D: 4096 },
    lost: new Promise<GPUDeviceLostInfo>(() => {}),
    queue: { writeBuffer() {}, submit() {} },
    addEventListener() {},
    removeEventListener() {},
    pushErrorScope() {},
    popErrorScope: () => Promise.resolve(null),
    createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
    createTexture: (desc: GPUTextureDescriptor) => {
      const sz = desc.size as GPUExtent3DDict;
      return {
        width: sz.width,
        height: sz.height ?? 1,
        createView: () => ({}) as GPUTextureView,
        destroy() {},
      } as unknown as GPUTexture;
    },
    createCommandEncoder: () =>
      ({
        beginRenderPass: () => ({
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        }),
        finish: () => ({}),
      }) as unknown as GPUCommandEncoder,
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createBindGroup: () => ({}) as GPUBindGroup,
    createShaderModule: () => ({}) as GPUShaderModule,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createRenderPipeline: () => ({}) as GPURenderPipeline,
    destroy() {},
  } as unknown as GPUDevice;

  const adapter = {
    features: device.features,
    limits: device.limits,
    info: { vendor: 'test', architecture: 'test', device: 'test', description: 'test' },
    requestDevice: () => Promise.resolve(device),
  } as unknown as GPUAdapter;

  return {
    requestAdapter: () => Promise.resolve(adapter),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  } as unknown as GPU;
}

function makeStubPass(name: string, order: number, log?: string[]): RenderPass {
  return {
    name,
    order,
    async init() {
      log?.push(`init:${name}`);
    },
    setRing(ring) {
      log?.push(`setRing:${name}:${ring.ends ?? 'rim'}`);
    },
    encode() {},
    destroy() {
      log?.push(`destroy:${name}`);
    },
  };
}

it('defers pins until first view, admits once, and silences mounted passes on glass or Minimal', async () => {
  const target = new EventTarget();
  vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
  vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target));
  const gate = new LazyEcology(new Set(['meadow-fireflies', '-sky-flocks']), true);
  try {
    const ring = { ...debugRing(4096), ends: 'caps' as const, bands: 6 };
    const view = { ts0: 0, s: ring.circumferenceM / 12, u: 50, h: 10 };
    const ctx = { ring, view, dtS: 1, timeS: 0 } as Parameters<typeof gate.frame>[0];
    const slots = [{ id: 'meadow-fireflies' }, { id: 'sky-flocks' }];
    const pass = { ...makeStubPass('meadow-fireflies', 380), setSerenityGain: vi.fn() };
    expect(gate.flags.has(pass.name)).toBe(false);
    expect(gate.frame(ctx, [], slots)).toBeNull();
    await gate.setMode('serene');
    expect(gate.frame(ctx, [], slots)).toEqual([slots[0]]);
    expect(gate.flags.has(pass.name)).toBe(true);
    expect(gate.frame(ctx, [], slots)).toBeNull();
    expect(gate.allow(pass)).toBe(true);
    expect(pass.setSerenityGain).toHaveBeenCalledWith(expect.any(Number), 0.75);
    view.s = ring.circumferenceM / 4;
    gate.frame(ctx, [], slots);
    expect(gate.allow(pass)).toBe(false);
    target.dispatchEvent(
      new MessageEvent('message', { data: { __arcwardLifeDensity: 'minimal' } }),
    );
    view.s = ring.circumferenceM / 12;
    gate.frame(ctx, [], slots);
    expect(gate.allow(pass)).toBe(false);
    expect(pass.setSerenityGain).toHaveBeenLastCalledWith(0, 0);

    // Horizon Pull cues honor #5672 LifeDensityMode directly without occupying micro-ecology slots.
    const cuesPass = { ...makeStubPass('horizon-cues', 393), setSerenityGain: vi.fn() };
    expect(gate.allow(cuesPass)).toBe(false);
    expect(cuesPass.setSerenityGain).toHaveBeenLastCalledWith(0, 0);
    await gate.setMode('serene');
    expect(gate.allow(cuesPass)).toBe(true);
    expect(cuesPass.setSerenityGain).toHaveBeenLastCalledWith(1, 0.75);
    await gate.setMode('rich');
    expect(gate.allow(cuesPass)).toBe(true);
    expect(cuesPass.setSerenityGain).toHaveBeenLastCalledWith(1, 1);

    expect(gate.allow(makeStubPass('terrain', 200))).toBe(true);
  } finally {
    gate.destroy();
    vi.unstubAllGlobals();
  }
});

it('mounts signal fires once when the page hands over the fires port, and never when opted out', () => {
  const target = new EventTarget();
  vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
  vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target));
  const gate = new LazyEcology(new Set(['render-sky']), true);
  const optedOut = new LazyEcology(new Set(['no-signal-fires']), true);
  try {
    const ring = debugRing(4096);
    const ctx = { ring, view: { ts0: 0, s: 0, u: 0, h: 2 }, dtS: 1, timeS: 0 } as Parameters<
      typeof gate.frame
    >[0];
    const slots = [{ id: 'sky' }, { id: 'signal-fires' }];
    expect(gate.frame(ctx, [], slots)).toBeNull();
    const handoff = { data: { __arcwardSignalFiresPort: true, port: {} } };
    target.dispatchEvent(new MessageEvent('message', handoff));
    target.dispatchEvent(new MessageEvent('message', handoff));
    expect(gate.flags.has('signal-fires')).toBe(true);
    expect(gate.frame(ctx, [], slots)).toEqual([slots[1]]);
    expect(gate.frame(ctx, [], slots)).toBeNull();
    expect(optedOut.flags.has('signal-fires')).toBe(false);
    expect(optedOut.frame(ctx, [], slots)).toBeNull();
  } finally {
    gate.destroy();
    optedOut.destroy();
    vi.unstubAllGlobals();
  }
});

it('defers micro-life from worker boot flags while keeping standalone flags intact (#6553)', () => {
  const target = new EventTarget();
  vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
  vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target));
  const workerGate = new LazyEcology(new Set(['micro-life', 'render-clouds']), true);
  const workbenchGate = new LazyEcology(new Set(['micro-life', 'render-clouds']), false);
  try {
    expect(workerGate.flags.has('micro-life')).toBe(false);
    expect(workerGate.flags.has('render-clouds')).toBe(true);
    expect(workbenchGate.flags.has('micro-life')).toBe(true);
  } finally {
    workerGate.destroy();
    workbenchGate.destroy();
    vi.unstubAllGlobals();
  }
});

describe('lazy pass discovery & metadata parity (#4765 Slice #1)', () => {
  it('maintains strict 1:1 parity between PASS_METADATA, discoverLazyPasses(), and every on-disk src/*/pass.ts', () => {
    const srcRoot = dirname(dirname(fileURLToPath(import.meta.url)));
    const diskIds = readdirSync(srcRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(srcRoot, d.name, 'pass.ts')))
      .map((d) => d.name)
      .sort();

    const eager = discoverPasses();
    const lazy = discoverLazyPasses();
    const metaIds = Object.keys(PASS_METADATA).sort();

    const lazyIds = lazy.map((e) => e.id);
    expect(lazyIds).toEqual(eager.map((e) => e.id));
    expect([...lazyIds].sort()).toEqual(diskIds);
    expect(metaIds).toEqual(diskIds);
    expect(lazy.length).toBeGreaterThan(100);

    const eagerById = new Map(eager.map((e) => [e.id, e.module]));
    for (const entry of lazy) {
      const actual = eagerById.get(entry.id);
      expect(actual, `${entry.id} exists in discoverPasses()`).toBeDefined();
      expect(entry.meta, `${entry.id} has static metadata`).toBeDefined();
      expect(typeof entry.load, `${entry.id} has async loader`).toBe('function');
      expect(entry.meta?.flag, `${entry.id} flag parity`).toBe(actual?.flag);
      expect(entry.meta?.supersededBy, `${entry.id} supersededBy parity`).toEqual(
        actual?.supersededBy,
      );
    }
  });

  it('matches enabledPasses() identically across bare-/, M1 fallback, and closed-cylinder flag sets', () => {
    const eager = discoverPasses();
    const lazy = discoverLazyPasses();
    const openRing = { ends: 'rim' as const, bands: 1 };
    const closedRing = { ends: 'caps' as const, bands: 6 };

    const scenarios: Array<{
      label: string;
      flags: ReadonlySet<string>;
      ring: { ends: 'rim' | 'caps'; bands: number };
    }> = [
      { label: 'empty-open', flags: new Set(), ring: openRing },
      { label: 'bare-root-open', flags: BARE_ROOT_RENDER_FLAGS, ring: openRing },
      {
        label: 'm1-fallback',
        flags: new Set(['render-sky', 'render-atmosphere', 'render-terrain']),
        ring: openRing,
      },
      { label: 'empty-closed', flags: new Set(), ring: closedRing },
      {
        label: 'closed-opt-out',
        flags: new Set(['no-endcap-veil', '-oneill-mirror-glint']),
        ring: closedRing,
      },
    ];

    for (const sc of scenarios) {
      const expectedIds = enabledPasses(eager, sc.flags, sc.ring).map((e) => e.id);
      const lazyIds = enabledLazyPasses(lazy, sc.flags, sc.ring).map((e) => e.id);
      expect(lazyIds, sc.label).toEqual(expectedIds);
    }

    // Bare `/` selects only the ~25 active passes (leaving >112 dormant passes unloaded) and
    // keeps superseded legacy M1 `sky` & `atmosphere` unloaded when `atmo-hifi` is active.
    const bareIds = enabledLazyPasses(lazy, BARE_ROOT_RENDER_FLAGS, openRing).map((e) => e.id);
    expect(bareIds).toContain('terrain');
    expect(bareIds).toContain('hifi-sky');
    expect(bareIds).toContain('atmosphere-hifi');
    expect(bareIds).not.toContain('sky');
    expect(bareIds).not.toContain('atmosphere');
    expect(bareIds).not.toContain('debug');
    expect(bareIds).not.toContain('shader-debug');
    expect(bareIds).not.toContain('sidekick');
    expect(lazy.length - bareIds.length).toBeGreaterThan(112);
  });

  it('loads ONLY enabled pass chunks and handles unlisted fallback entries cleanly', async () => {
    const loadCounts = new Map<string, number>();
    const makeSpyEntry = (id: string, actualFlag: string, includeMeta: boolean): LazyPassEntry => ({
      id,
      ...(includeMeta ? { meta: { flag: actualFlag } } : {}),
      load: async (): Promise<PassModule> => {
        loadCounts.set(id, (loadCounts.get(id) ?? 0) + 1);
        return {
          flag: actualFlag,
          default: () => makeStubPass(id, 200),
        };
      },
    });

    const entries: LazyPassEntry[] = [
      makeSpyEntry('debug', 'debug-grid', true),
      makeSpyEntry('dormant-a', 'dormant-a', true),
      makeSpyEntry('dormant-b', 'dormant-b', true),
      makeSpyEntry('unlisted-on', 'debug-grid', false),
      makeSpyEntry('unlisted-off', 'other-flag', false),
    ];

    const loaded = await loadEnabledPasses(
      new Set(['debug-grid']),
      { ends: 'rim', bands: 1 },
      entries,
    );
    expect(loaded.map((e) => e.id)).toEqual(['debug', 'unlisted-on']);
    expect(loadCounts.get('debug')).toBe(1);
    expect(loadCounts.get('unlisted-on')).toBe(1);
    expect(loadCounts.get('unlisted-off')).toBe(1);
    expect(loadCounts.has('dormant-a')).toBe(false);
    expect(loadCounts.has('dormant-b')).toBe(false);
  });

  it('keeps Renderer and HifiSkyPass free of eager static imports of passes.ts, CraftPass, ShaderDebugPass, and M1 SkyPass', () => {
    const frameDir = dirname(fileURLToPath(import.meta.url));
    const rendererSrc = readFileSync(join(frameDir, 'renderer.ts'), 'utf8');
    expect(rendererSrc).not.toMatch(/['"]\.\/passes\.ts['"]/);
    expect(rendererSrc).not.toMatch(/['"]\.\.\/craft\/pass\.ts['"]/);
    expect(rendererSrc).not.toMatch(/['"]\.\.\/shader-debug\/pass\.ts['"]/);
    expect(rendererSrc).not.toMatch(/['"]\.\.\/sidekick\/(?:pass|drone-pass)\.ts['"]/);

    const workerSrc = readFileSync(join(dirname(frameDir), 'worker.ts'), 'utf8');
    expect(workerSrc).not.toMatch(/['"]\.\/sidekick\/(?:pass|drone-pass)\.ts['"]/);

    const hifiSkySrc = readFileSync(
      join(dirname(frameDir), 'atmosphere-hifi/hifi-sky-pass.ts'),
      'utf8',
    );
    expect(hifiSkySrc).not.toMatch(/['"]\.\.\/sky\/pass\.ts['"]/);
  });

  it('bundles only default-on bare / passes in DEFAULT_BOOT_PASS_IDS while leaving opt-in and superseded passes split (#5607)', async () => {
    const idSet = new Set(DEFAULT_BOOT_PASS_IDS);
    expect(idSet.size).toBe(DEFAULT_BOOT_PASS_IDS.length);
    for (const id of DEFAULT_BOOT_PASS_IDS) {
      expect(Object.hasOwn(PASS_METADATA, id), `default boot pass "${id}" in PASS_METADATA`).toBe(
        true,
      );
    }
    for (const excluded of [
      'craft',
      'sky',
      'atmosphere',
      'debug',
      'shader-debug',
      'sidekick',
      'noctilucent-clouds',
      'rim-aurora',
      'endcap-veil',
    ]) {
      expect(idSet.has(excluded), `${excluded} must stay outside default boot pass bundle`).toBe(
        false,
      );
    }

    const loaded = await loadEnabledPasses(
      new Set(['render-terrain', 'render-hifi', 'atmo-hifi']),
      { ends: 'rim', bands: 1 },
    );
    expect(loaded.map((e) => e.id)).toContain('terrain');
    expect(loaded.map((e) => e.id)).toContain('prepass');
    expect(loaded.map((e) => e.id)).toContain('hifi-sky');
  });

  it('splits Stage-1, Stage-2 HiFi, and mobile-dropped Stage-2 world bundles cleanly (#6420)', async () => {
    const s1 = new Set(STAGE1_DEFAULT_PASS_IDS);
    const s2Hifi = new Set(STAGE2_HIFI_PASS_IDS);
    const s2World = new Set(STAGE2_WORLD_PASS_IDS);

    expect(s1.size).toBe(STAGE1_DEFAULT_PASS_IDS.length);
    expect(s2Hifi.size).toBe(STAGE2_HIFI_PASS_IDS.length);
    expect(s2World.size).toBe(STAGE2_WORLD_PASS_IDS.length);

    for (const id of s1) {
      expect(STAGE1_BOOT_PASS_IDS.has(id), `${id} in Stage-1 default bundle`).toBe(true);
      expect(s2Hifi.has(id)).toBe(false);
      expect(s2World.has(id)).toBe(false);
    }
    for (const id of [...s2Hifi, ...s2World]) {
      expect(STAGE1_BOOT_PASS_IDS.has(id), `${id} must not be Stage-1`).toBe(false);
    }
    for (const id of s2Hifi) {
      expect(s2World.has(id)).toBe(false);
    }

    expect([...s1, ...s2Hifi, ...s2World].sort()).toEqual([...DEFAULT_BOOT_PASS_IDS].sort());
    expect(Object.keys(DEFAULT_PASS_MODULES).sort()).toEqual([...s1].sort());
    expect(Object.keys(STAGE2_HIFI_PASS_MODULES).sort()).toEqual([...s2Hifi].sort());
    expect(Object.keys(STAGE2_WORLD_PASS_MODULES).sort()).toEqual([...s2World].sort());

    // Mobile / low-start bare-root flags omit living-ring, world-objects, scenery, and
    // bare-root-lazy passes, so enabledLazyPasses must never schedule STAGE2_WORLD_PASS_IDS.
    const entries = discoverLazyPasses();
    const lowStartFlags = new Set(
      [...BARE_ROOT_RENDER_FLAGS].filter(
        (f) => f !== 'digging' && f !== 'world-markings' && f !== 'building',
      ),
    );
    const lowStartIds = new Set(
      enabledLazyPasses(entries, lowStartFlags, { ends: 'rim', bands: 1 }).map((e) => e.id),
    );
    for (const worldId of s2World) {
      expect(lowStartIds.has(worldId), `mobile/low-start must skip ${worldId}`).toBe(false);
    }

    // Partitioning into Stage-1 vs Stage-2 never puts any Stage-2 pass in Stage-1 slots.
    const desktopFlags = new Set([...BARE_ROOT_RENDER_FLAGS, 'fauna', 'models', 'arch-optics']);
    const desktopCandidates: PassSlot[] = enabledLazyPasses(entries, desktopFlags, {
      ends: 'rim',
      bands: 1,
    }).map((e) => ({
      id: e.id,
      meta: e.meta,
      module: null,
      load: e.load,
      loadPromise: null,
    }));
    const partitioned = partitionBootSlots(desktopCandidates, true);
    for (const slot of partitioned.stage1) {
      expect(s2Hifi.has(slot.id), `Stage-1 must exclude ${slot.id}`).toBe(false);
      expect(s2World.has(slot.id), `Stage-1 must exclude ${slot.id}`).toBe(false);
    }
    expect(partitioned.stage2.some((slot) => s2Hifi.has(slot.id))).toBe(true);
    expect(partitioned.stage2.some((slot) => s2World.has(slot.id))).toBe(true);
  });

  it('loads Stage-1 passes without dynamically importing Stage-2 chunks, and skips stage2-world on low-start (#6420)', async () => {
    vi.resetModules();
    let stage1Loads = 0;
    let stage2HifiLoads = 0;
    let stage2WorldLoads = 0;
    const stubModule = (flagName: string): PassModule => ({
      flag: flagName,
      default: () =>
        ({ name: flagName, order: 100, init() {}, encode() {} }) as unknown as ReturnType<
          PassModule['default']
        >,
    });

    vi.doMock('./default-passes.ts', () => {
      stage1Loads++;
      return {
        DEFAULT_PASS_MODULES: {
          terrain: stubModule('render-terrain'),
          'hifi-sky': stubModule('atmo-hifi'),
          'atmosphere-hifi': stubModule('atmo-hifi'),
          'atmo-hifi-apply': stubModule('atmo-hifi'),
        },
      };
    });
    vi.doMock('./stage2-hifi-passes.ts', () => {
      stage2HifiLoads++;
      return {
        STAGE2_HIFI_PASS_MODULES: {
          ambient: stubModule('render-ambient'),
        },
      };
    });
    vi.doMock('./stage2-world-passes.ts', () => {
      stage2WorldLoads++;
      return {
        STAGE2_WORLD_PASS_MODULES: {
          models: stubModule('models'),
        },
      };
    });

    try {
      const freshLazy = await import('./passes-lazy.ts');

      // Stage-1 Frame-1 flags import only default-passes.ts.
      const stage1Loaded = await freshLazy.loadEnabledPasses(
        new Set(['render-terrain', 'atmo-hifi']),
        { ends: 'rim', bands: 1 },
      );
      expect(stage1Loaded.map((e) => e.id).sort()).toEqual([
        'atmo-hifi-apply',
        'atmosphere-hifi',
        'hifi-sky',
        'terrain',
      ]);
      expect(stage1Loads).toBe(1);
      expect(stage2HifiLoads).toBe(0);
      expect(stage2WorldLoads).toBe(0);

      // Mobile / low-start Stage-2 loads stage2-hifi-passes.ts but NEVER stage2-world-passes.ts.
      const lowStartStage2 = await freshLazy.loadEnabledPasses(
        new Set(['render-terrain', 'render-ambient']),
        { ends: 'rim', bands: 1 },
      );
      expect(lowStartStage2.map((e) => e.id).sort()).toEqual(['ambient', 'terrain']);
      expect(stage2HifiLoads).toBe(1);
      expect(stage2WorldLoads).toBe(0);

      // Desktop Stage-2 loads stage2-world-passes.ts cleanly when requested.
      const desktopStage2 = await freshLazy.loadEnabledPasses(
        new Set(['render-terrain', 'models']),
        { ends: 'rim', bands: 1 },
      );
      expect(desktopStage2.map((e) => e.id).sort()).toEqual(['models', 'terrain']);
      expect(stage2WorldLoads).toBe(1);
    } finally {
      vi.doUnmock('./default-passes.ts');
      vi.doUnmock('./stage2-hifi-passes.ts');
      vi.doUnmock('./stage2-world-passes.ts');
      vi.resetModules();
    }
  });
});

describe('Renderer lazy pass lifecycle & structural pass hooks (#4765 Slice #1)', () => {
  const prevStage = globalThis.GPUShaderStage;
  const prevBufUsage = globalThis.GPUBufferUsage;
  const prevTexUsage = globalThis.GPUTextureUsage;

  beforeEach(() => {
    stopObs();
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = { FRAGMENT: 2 };
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = {
      COPY_DST: 0x0008,
      UNIFORM: 0x0040,
    };
    (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = {
      COPY_SRC: 0x01,
      RENDER_ATTACHMENT: 0x10,
    };
  });

  afterEach(() => {
    stopObs();
    (globalThis as { GPUShaderStage?: unknown }).GPUShaderStage = prevStage;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage = prevBufUsage;
    (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = prevTexUsage;
  });

  it('pre-warms only active passes, lazily loads closed-cylinder passes on setRing(caps), and caches modules across switches', async () => {
    const loadCounts = new Map<string, number>();
    const events: string[] = [];
    const makeLazy = (id: string, order: number, flag: string): LazyPassEntry => ({
      id,
      meta: { flag },
      load: async () => {
        loadCounts.set(id, (loadCounts.get(id) ?? 0) + 1);
        return { flag, default: () => makeStubPass(id, order, events) };
      },
    });

    const lazyPasses: LazyPassEntry[] = [
      makeLazy('active-a', 200, 'flag-a'),
      makeLazy('dormant-b', 210, 'flag-b'),
      makeLazy('endcap-veil', 375, CLOSED_CYLINDER_AUTO_FLAGS[0] as string),
    ];

    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(['flag-a']),
      quality: 'low',
      lazyPasses,
      gpu: makeFakeGpu(),
    });
    const openRing = debugRing();
    const closedRing = { ...openRing, ends: 'caps' as const, bands: 6 };

    try {
      await r.start();
      // Only active-a pre-warmed during start(); dormant-b and endcap-veil stay completely unloaded.
      expect(loadCounts.get('active-a')).toBe(1);
      expect(loadCounts.has('dormant-b')).toBe(false);
      expect(loadCounts.has('endcap-veil')).toBe(false);

      r.setRing(openRing);
      await vi.waitFor(() => expect(r.stats.passes).toEqual(['active-a']));
      expect(loadCounts.has('dormant-b')).toBe(false);
      expect(loadCounts.has('endcap-veil')).toBe(false);

      // Runtime transition to closed cylinder dynamically imports endcap-veil on demand.
      r.setRing(closedRing);
      await vi.waitFor(() => expect(r.stats.passes).toEqual(['active-a', 'endcap-veil']));
      expect(loadCounts.get('endcap-veil')).toBe(1);
      expect(loadCounts.has('dormant-b')).toBe(false);

      // Switching back to open ring and then closed again reuses the cached module (no second load).
      r.setRing(openRing);
      await vi.waitFor(() => expect(r.stats.passes).toEqual(['active-a']));
      r.setRing(closedRing);
      await vi.waitFor(() => expect(r.stats.passes).toEqual(['active-a', 'endcap-veil']));
      expect(loadCounts.get('endcap-veil')).toBe(1);
    } finally {
      r.destroy();
    }
  });

  it('isolates failed chunk load without retrying on subsequent setRing() and cancels stale mid-load mounts', async () => {
    const errors: Array<{ kind?: string; pass?: string }> = [];
    initObs({
      thread: 'render',
      dev: true,
      port: {
        postMessage(batch: { records?: Array<{ k: string; d?: Record<string, string> }> }) {
          for (const rec of batch?.records ?? []) {
            if (rec.k === 'error') errors.push(rec.d ?? {});
          }
        },
      } as unknown as MessagePort,
    });

    let brokenLoads = 0;
    let releaseSlowLoad!: () => void;
    let slowFactoryCalls = 0;
    const slowGate = new Promise<void>((res) => {
      releaseSlowLoad = res;
    });

    const lazyPasses: LazyPassEntry[] = [
      {
        id: 'good',
        meta: { flag: 'good' },
        load: async () => ({ flag: 'good', default: () => makeStubPass('good', 200) }),
      },
      {
        id: 'broken',
        meta: { flag: 'good' },
        load: async () => {
          brokenLoads++;
          throw new Error('chunk 404');
        },
      },
      {
        id: 'endcap-veil',
        meta: { flag: CLOSED_CYLINDER_AUTO_FLAGS[0] as string },
        load: async () => {
          await slowGate;
          return {
            flag: CLOSED_CYLINDER_AUTO_FLAGS[0] as string,
            default: () => {
              slowFactoryCalls++;
              return makeStubPass('endcap-veil', 375);
            },
          };
        },
      },
    ];

    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(['good']),
      quality: 'low',
      lazyPasses,
      gpu: makeFakeGpu(),
    });
    const openRing = debugRing();
    const closedRing = { ...openRing, ends: 'caps' as const, bands: 6 };

    try {
      await r.start();
      r.setRing(openRing);
      await vi.waitFor(() => expect(r.stats.passes).toEqual(['good']));
      flushObs();
      expect(brokenLoads).toBe(1);
      expect(errors.some((e) => e.kind === 'render.pass' && e.pass === 'broken')).toBe(true);

      // Transition open -> closed starts slow chunk load; switching back to open before resolve
      // discards the stale load without ever instantiating the pass or re-fetching broken.
      r.setRing(closedRing);
      await Promise.resolve();
      r.setRing(openRing);
      releaseSlowLoad();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(r.stats.passes).toEqual(['good']);
      expect(slowFactoryCalls).toBe(0);
      expect(brokenLoads).toBe(1);
    } finally {
      r.destroy();
    }
  });

  it('routes setShaderDebug, probeShaderDebug, and setCraftState structurally without touching non-craft passes', async () => {
    const debugCalls: string[] = [];
    let craftStates = 0;
    let slipstreamCalls = 0;
    const probeResult: ShaderDebugProbe = {
      normX: 0.5,
      normY: 0.5,
      depth: 0.25,
      distanceM: 12,
      worldPos: [0, 0, 12],
      normal: [0, 0, 1],
    };

    const debugPass: RenderPass & {
      setMode(m: ShaderDebugMode): void;
      setSplitX(x: number): void;
      requestProbe(nx: number, ny: number): Promise<ShaderDebugProbe | null>;
    } = {
      ...makeStubPass('shader-debug', 795),
      setMode(m) {
        debugCalls.push(`mode:${m}`);
      },
      setSplitX(x) {
        debugCalls.push(`split:${x}`);
      },
      async requestProbe() {
        return probeResult;
      },
    };

    const craftPass: RenderPass & { setCraftState(s: CraftTelemetry): void } = {
      ...makeStubPass('craft', 330),
      setCraftState() {
        craftStates++;
      },
    };

    // Another pass with a differently-typed `setCraftState` must NOT be called by Renderer.
    const slipstreamPass: RenderPass & { setCraftState(s: unknown): void } = {
      ...makeStubPass('craft-slipstream', 331),
      setCraftState() {
        slipstreamCalls++;
      },
    };

    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(['shader-debug', CRAFT_FLAG, 'craft-slipstream']),
      quality: 'low',
      passes: [
        { id: 'shader-debug', module: { flag: 'shader-debug', default: () => debugPass } },
        { id: 'craft', module: { flag: CRAFT_FLAG, default: () => craftPass } },
        {
          id: 'craft-slipstream',
          module: { flag: 'craft-slipstream', default: () => slipstreamPass },
        },
      ],
      gpu: makeFakeGpu(),
    });

    try {
      await r.start();
      r.setRing(debugRing());
      await vi.waitFor(() => expect(r.stats.passes).toHaveLength(3));

      r.setShaderDebug('normals', 0.35);
      expect(debugCalls).toEqual(['mode:normals', 'split:0.35']);
      expect(await r.probeShaderDebug(0.5, 0.5)).toEqual(probeResult);

      r.setCraftState({
        tier: 'ship',
        mounted: true,
        speedMps: 400,
        velS: 400,
        velU: 0,
        velH: 0,
        altAglM: 50,
        energy: 1,
        boostActive: true,
        overWater: false,
        grounded: false,
        airDensity: 1,
        effectiveG: 1,
        rollRad: 0,
        reducedMotion: false,
      });
      expect(craftStates).toBe(1);
      expect(slipstreamCalls).toBe(0);
    } finally {
      r.destroy();
    }
  });

  it('defers dormant CraftPass in worker lazy mode until active craft telemetry arrives (#6321)', async () => {
    const target = new EventTarget();
    vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
    vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target));
    let craftLoadCalls = 0;
    let craftStates = 0;
    const craftPass: RenderPass & { setCraftState(s: CraftTelemetry): void } = {
      ...makeStubPass('craft', 330),
      setCraftState() {
        craftStates++;
      },
    };
    const terrainPass = makeStubPass('terrain', 200);
    const r = new Renderer({
      size: { width: 32, height: 16 },
      flags: new Set(['render-terrain', CRAFT_FLAG]),
      quality: 'low',
      lazyPasses: [
        {
          id: 'terrain',
          meta: { flag: 'render-terrain' },
          load: async () => ({ flag: 'render-terrain', default: () => terrainPass }),
        },
        {
          id: 'craft',
          meta: { flag: CRAFT_FLAG },
          load: async () => {
            craftLoadCalls++;
            return { flag: CRAFT_FLAG, default: () => craftPass };
          },
        },
      ],
      gpu: makeFakeGpu(),
    });
    try {
      await r.start();
      r.setRing(debugRing());
      await vi.waitFor(() => expect(r.stats.passes).toEqual(['terrain']));
      expect(craftLoadCalls).toBe(0);

      // Inactive 'none' craft telemetry keeps CraftPass unloaded.
      r.setCraftState({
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
      });
      await Promise.resolve();
      expect(craftLoadCalls).toBe(0);
      expect(r.stats.passes).toEqual(['terrain']);

      // Activating craft dynamically loads CraftPass, mounts it, and forwards the telemetry snapshot.
      r.setCraftState({
        tier: 'flycycle',
        mounted: true,
        speedMps: 42,
        velS: 42,
        velU: 0,
        velH: 0,
        altAglM: 3,
        energy: 1,
        boostActive: false,
        overWater: false,
        grounded: false,
        airDensity: 1,
        effectiveG: 1,
        rollRad: 0,
        reducedMotion: false,
      });
      await vi.waitFor(() => expect(r.stats.passes).toEqual(['terrain', 'craft']));
      expect(craftLoadCalls).toBe(1);
      expect(craftStates).toBe(1);
    } finally {
      r.destroy();
      vi.unstubAllGlobals();
    }
  });
});
