import {
  type CraftTier,
  MODEL_INSTANCE_STRIDE,
  MODEL_MANIFEST_VERSION,
  type ModelManifest,
  type ModelSites,
  type RenderPass,
  type RingSpec,
  type WorkerScope,
} from '@arcward/core';
import { discoverPasses } from '@arcward/render';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachModels } from './boot.ts';
import {
  appendCraftModelInstance,
  indexModelManifest,
  packModelInstancesInto,
  safeModelSiteDeltaS,
  selectModelIndexForSite,
  wrapModelSiteAbsS,
} from './packer.ts';
import {
  attachModelsRenderBridge,
  type CraftExternalModelPassTaker,
  createModelsSender,
  isModelsPortMessage,
  type ModelsPassTaker,
} from './render-bridge.ts';
import { ModelSiteTileCache } from './tile-cache.ts';

type RealCraftPassLike = RenderPass &
  CraftExternalModelPassTaker & {
    hasExternalModelTier(tier: CraftTier): boolean;
  };

function createRealCraftPass(): RealCraftPassLike {
  const entry = discoverPasses().find((p) => p.id === 'craft');
  if (!entry) {
    throw new Error('discoverPasses() did not find craft pass');
  }
  return entry.module.default() as unknown as RealCraftPassLike;
}

function makeManifest(ids: readonly string[]): ModelManifest {
  const boundsM = { min: [-1, -1, -1], max: [1, 1, 1], radius: 2 } as const;
  const lods = [{ firstIndex: 0, indexCount: 120, maxDistanceM: 1200 }] as const;
  return {
    version: MODEL_MANIFEST_VERSION,
    models: ids.map((id) => ({
      id,
      file: `${id.replaceAll('/', '-')}.glb`,
      kind: id.startsWith('craft/') ? 'craft' : 'prop',
      bytes: 4096,
      vertexCount: 48,
      lods,
      boundsM,
      materials: ['metal'],
    })),
  };
}

function makeFakePortPair(): {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  readonly p1Listeners: Set<(ev: MessageEvent) => void>;
  readonly p2Listeners: Set<(ev: MessageEvent) => void>;
} {
  const p1Listeners = new Set<(ev: MessageEvent) => void>();
  const p2Listeners = new Set<(ev: MessageEvent) => void>();
  const makePort = (
    own: Set<(ev: MessageEvent) => void>,
    peer: Set<(ev: MessageEvent) => void>,
  ): MessagePort =>
    ({
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') own.add(fn);
      },
      removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') own.delete(fn);
      },
      postMessage(data: unknown) {
        for (const fn of [...peer]) {
          fn({ data } as MessageEvent);
        }
      },
      start() {},
      close() {
        own.clear();
      },
    }) as unknown as MessagePort;

  return {
    port1: makePort(p1Listeners, p2Listeners),
    port2: makePort(p2Listeners, p1Listeners),
    p1Listeners,
    p2Listeners,
  };
}

function makeFakeModelPass(): RenderPass &
  ModelsPassTaker & {
    readonly manifests: ModelManifest[];
    readonly counts: number[];
  } {
  const manifests: ModelManifest[] = [];
  const counts: number[] = [];
  return {
    name: 'models-stub',
    order: 245,
    async init() {},
    setRing() {},
    encode() {},
    destroy() {},
    manifests,
    counts,
    setManifest(manifest: ModelManifest) {
      manifests.push(manifest);
    },
    setInstances(_packed: Float32Array, count: number) {
      counts.push(count);
    },
  };
}

describe('apps/web/src/models/render-bridge, boot & tile-cache', () => {
  it('retries a transient mounted GLB failure once without eager fetching', async () => {
    const { port1, port2 } = makeFakePortPair();
    const hooks = attachModelsRenderBridge({
      addEventListener(type, listener) {
        if (type === 'message')
          (listener as (ev: MessageEvent) => void)({
            data: { __arcwardModelsPort: true, port: port2 },
          } as MessageEvent);
      },
    });
    const pass = makeFakeModelPass();
    const apply = vi.spyOn(pass, 'setManifest');
    hooks.onPasses?.([pass], ringSpecFromName('amber-hollow').spec);
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response('glb'));
    try {
      const manifest = makeManifest(['craft/personal-ship']);
      createModelsSender(port1).setManifest(manifest, '/assets/models/');
      expect(fetcher).not.toHaveBeenCalled();
      const entry = manifest.models[0];
      const load = apply.mock.calls[0]?.[1]?.fetchBytes;
      if (!entry || !load) throw new Error('Missing lazy model loader');
      expect((await load(entry.file, entry)).byteLength).toBe(3);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      fetcher.mockRestore();
    }
  });

  it('wires real CraftPass.setExternalModelTier for loaded 3D craft models, replays on recovery, preserves across ring switches, and resets on stop()', () => {
    const specA = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const specB = ringSpecFromName('velvet-ridge', { ringClass: 'great' }).spec;
    const scopeListeners: Array<(ev: MessageEvent) => void> = [];
    const scope: Pick<WorkerScope, 'addEventListener'> = {
      addEventListener(type, fn) {
        if (type === 'message') scopeListeners.push(fn as (ev: MessageEvent) => void);
      },
    };
    const hooks = attachModelsRenderBridge(scope);
    const { port1, port2 } = makeFakePortPair();

    // Transfer the port twice — second handoff of the same port must be a no-op (no duplicate listeners).
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardModelsPort: true, port: port2 } } as MessageEvent);
      fn({ data: { __arcwardModelsPort: true, port: port2 } } as MessageEvent);
    }

    const modelPass = makeFakeModelPass();
    const craftPass = createRealCraftPass();
    hooks.onPasses?.([modelPass, craftPass], specA);

    expect(craftPass.hasExternalModelTier('ship')).toBe(false);
    expect(craftPass.hasExternalModelTier('flycycle')).toBe(false);

    const sender = createModelsSender(port1);
    const shipOnlyManifest = makeManifest(['props/cairn', 'craft/personal-ship']);
    sender.setManifest(shipOnlyManifest, '/assets/models/');

    expect(modelPass.manifests).toHaveLength(1);
    expect(craftPass.hasExternalModelTier('ship')).toBe(true);
    expect(craftPass.hasExternalModelTier('flycycle')).toBe(false);

    // Send 1 instance and verify no duplicate listener fired twice.
    const packed = new Float32Array(MODEL_INSTANCE_STRIDE * 2);
    sender.sendInstances(ringKey(specA), packed, 1);
    expect(modelPass.counts.at(-1)).toBe(1);
    const countCallsAfterOne = modelPass.counts.length;

    // Int32-overflow count (0x1_0000_0001 = 4294967297) must clamp to capacity (2), NOT wrap to 1.
    sender.sendInstances(ringKey(specA), packed, 0x1_0000_0001);
    expect(modelPass.counts).toHaveLength(countCallsAfterOne + 1);
    expect(modelPass.counts.at(-1)).toBe(2);

    // Non-finite count clamps cleanly to 0.
    sender.sendInstances(ringKey(specA), packed, Number.NaN);
    expect(modelPass.counts.at(-1)).toBe(0);

    // Device recovery (`onPasses` with fresh passes) replays manifest + CraftPass external tier!
    const recoveredModelPass = makeFakeModelPass();
    const recoveredCraftPass = createRealCraftPass();
    hooks.onPasses?.([recoveredModelPass, recoveredCraftPass], specA);
    expect(recoveredModelPass.manifests).toHaveLength(1);
    expect(recoveredCraftPass.hasExternalModelTier('ship')).toBe(true);
    expect(recoveredCraftPass.hasExternalModelTier('flycycle')).toBe(false);

    // Ring-scoped clear (ring switch) keeps manifest & external craft tier active!
    sender.clear(ringKey(specA));
    hooks.onRing?.(specB);
    expect(recoveredCraftPass.hasExternalModelTier('ship')).toBe(true);

    // Updating manifest to include both flycycle & ship enables both tiers.
    sender.setManifest(makeManifest(['craft/flycycle', 'craft/personal-ship']), '/assets/models/');
    expect(recoveredCraftPass.hasExternalModelTier('ship')).toBe(true);
    expect(recoveredCraftPass.hasExternalModelTier('flycycle')).toBe(true);

    // Removing ModelPass from pipeline immediately restores procedural 2D craft silhouettes.
    hooks.onPasses?.([recoveredCraftPass], specB);
    expect(recoveredCraftPass.hasExternalModelTier('ship')).toBe(false);
    expect(recoveredCraftPass.hasExternalModelTier('flycycle')).toBe(false);

    // Restoring ModelPass re-enables both tiers; unscoped clear() (teardown) resets them to false.
    hooks.onPasses?.([recoveredModelPass, recoveredCraftPass], specB);
    expect(recoveredCraftPass.hasExternalModelTier('ship')).toBe(true);
    expect(recoveredCraftPass.hasExternalModelTier('flycycle')).toBe(true);
    sender.clear();
    expect(recoveredCraftPass.hasExternalModelTier('ship')).toBe(false);
    expect(recoveredCraftPass.hasExternalModelTier('flycycle')).toBe(false);
  });

  it('preserves manifest & CraftPass external tier across attachModels ring switch and clears on stop()', async () => {
    const specA = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const specB = ringSpecFromName('velvet-ridge', { ringClass: 'great' }).spec;
    const scopeListeners: Array<(ev: MessageEvent) => void> = [];
    const hooks = attachModelsRenderBridge({
      addEventListener(type, fn) {
        if (type === 'message') scopeListeners.push(fn as (ev: MessageEvent) => void);
      },
    });
    const { port1, port2 } = makeFakePortPair();
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardModelsPort: true, port: port2 } } as MessageEvent);
    }

    const modelPass = makeFakeModelPass();
    const craftPass = createRealCraftPass();
    hooks.onPasses?.([modelPass, craftPass], specA);

    type RingCb = (next: {
      spec: RingSpec;
      spawn: { ts0: number; s: number; u: number; h: number };
      look: [number, number];
    }) => void;
    const ringListeners: RingCb[] = [];
    const fakeApp = {
      spec: specA,
      address: 'ring-a',
      sim: {
        on() {
          return () => {
            throw new Error('teardown boom');
          };
        },
      },
      readLiveView: () => ({
        pos: { ts0: 0, s: 10, u: 0, h: 2 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange(cb: RingCb) {
        ringListeners.push(cb);
        return () => {
          throw new Error('ring off boom');
        };
      },
    } as unknown as Pick<
      App,
      'spec' | 'sim' | 'address' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
    >;

    const ctrl = attachModels(fakeApp, {
      renderPort: port1,
      maxInstances: Number.NaN,
      fadeStartM: Number.NaN,
      maxDistM: Number.NaN,
      fetchManifest: async () => makeManifest(['craft/personal-ship']),
      queryModelSites: (_ctx, key): ModelSites => ({ key, sites: [] }),
    });

    await ctrl.ready;
    expect(craftPass.hasExternalModelTier('ship')).toBe(true);

    // Switching ring sends ring-scoped clear(prevRingKey), keeping CraftPass external tier active!
    for (const cb of ringListeners) {
      cb({
        spec: specB,
        spawn: { ts0: 0, s: 0, u: 0, h: 5 },
        look: [Number.NaN, 0],
      });
    }
    hooks.onRing?.(specB);
    expect(craftPass.hasExternalModelTier('ship')).toBe(true);
    expect(ctrl.getStats().ringKey).toBe(ringKey(specB));

    // Stopping isolates throwing unsubscribes AND sends unscoped clear() resetting CraftPass to false!
    expect(() => ctrl.stop()).not.toThrow();
    expect(craftPass.hasExternalModelTier('ship')).toBe(false);
  });

  it('handles rejecting fetchManifest, degenerate TileCache inputs, and throwing tile queries cleanly', async () => {
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const fakeApp = {
      spec,
      address: 'ring-err',
      sim: undefined,
      readLiveView: () => ({
        pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
        look: [Number.NaN, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange: undefined,
    } as unknown as Pick<
      App,
      'spec' | 'sim' | 'address' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
    >;

    const ctrl = attachModels(fakeApp, {
      fetchManifest: async () => {
        throw new Error('network down');
      },
    });
    // Must resolve cleanly instead of causing an unhandled promise rejection.
    await expect(ctrl.ready).resolves.toBeUndefined();
    expect(ctrl.refresh()).toBe(0);
    ctrl.stop();

    let call = 0;
    const query = vi.fn((_ctx, key): ModelSites => {
      call++;
      if (call === 1) throw new Error('tile query boom');
      return { key, sites: [] };
    });
    const cache = new ModelSiteTileCache(query, {
      tileLevel: Number.NaN,
      maxTiles: Number.NaN,
      radiusM: Number.NaN,
      nowMs: () => {
        throw new Error('clock boom');
      },
    });

    // Degenerate specs and non-finite cameras return empty without throwing.
    expect(cache.collectNear({ ...spec, circumferenceM: 0 }, { ts0: 0, s: 0, u: 0, h: 0 })).toEqual(
      [],
    );
    expect(cache.collectNear(spec, { ts0: 0, s: Number.NaN, u: 0, h: 0 })).toEqual([]);

    // Valid camera survives throwing tile query #1 and throwing clock, populating remaining tiles.
    expect(() => cache.collectNear(spec, { ts0: 0, s: 0, u: 0, h: 0 })).not.toThrow();
    expect(query).toHaveBeenCalled();
    expect(cache.cachedTileCount).toBeGreaterThan(0);
  });

  it('guards ts0 overflow, prototype keys, NaN packer options, null passes, and array opts', () => {
    const circM = 1_048_576;
    const hugeA = { ts0: 1e305, s: 1e308, u: 0, h: 10 };
    const hugeB = { ts0: -1e305, s: -1e308, u: 0, h: 10 };
    expect(Number.isFinite(wrapModelSiteAbsS(hugeA, circM))).toBe(true);
    expect(Number.isFinite(safeModelSiteDeltaS(hugeA, hugeB, circM))).toBe(true);

    const manifest: ModelManifest = {
      version: MODEL_MANIFEST_VERSION,
      models: [
        {
          id: 'ruin/arch',
          kind: 'ruin',
          url: 'ruin.glb',
          boundsRadiusM: 10,
          lods: [100],
        } as unknown as ModelManifest['models'][number],
      ],
    };
    const idx = indexModelManifest(manifest);
    expect(selectModelIndexForSite({ modelKind: 'toString' as never, seed: 1 }, idx)).toBe(-1);

    const out = new Float32Array(MODEL_INSTANCE_STRIDE * 4);
    expect(
      appendCraftModelInstance(
        out,
        0,
        { tier: 'toString' as never, mounted: true, yawRad: 0 },
        manifest,
      ),
    ).toBe(0);
    expect(appendCraftModelInstance(out, -5, null, manifest)).toBe(0);

    // NaN maxDistM / maxInstances fall back safely instead of admitting infinite distances.
    const farSite = {
      pos: { ts0: 0, s: 5000, u: 0, h: 0 },
      modelKind: 'ruin' as const,
      seed: 1,
      scale: 1,
      yawRad: 0,
    };
    expect(
      packModelInstancesInto(out, [farSite], { ts0: 0, s: 0, u: 0, h: 0 }, circM, manifest, {
        maxDistM: Number.NaN,
        maxInstances: Number.NaN,
      }),
    ).toBe(0);

    // Prototype-inherited port message & null passes in render-bridge.
    const protoPortMsg = Object.create({
      __arcwardModelsPort: true,
      port: { addEventListener() {} },
    });
    expect(isModelsPortMessage(protoPortMsg)).toBe(false);
    expect(isModelsPortMessage([] as never)).toBe(false);
    const hooks = attachModelsRenderBridge(
      { addEventListener: () => {} } as unknown as Pick<WorkerScope, 'addEventListener'>,
      {
        onPasses() {
          throw new Error('base hook boom');
        },
      },
    );
    expect(() => hooks.onPasses?.([null as never, undefined as never], {} as never)).not.toThrow();

    // Array opts in ModelSiteTileCache & createModelsSender(null) fail closed.
    const arrCache = new ModelSiteTileCache((_ctx, key) => ({ key, sites: [] }), [] as never);
    expect(arrCache.collectNear([] as never, [] as never)).toEqual([]);
    const nullSender = createModelsSender(null as never);
    expect(() => nullSender.clear()).not.toThrow();
    expect(() => nullSender.close()).not.toThrow();
  });
});
