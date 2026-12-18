import {
  MODEL_INSTANCE_FIELD,
  MODEL_MANIFEST_VERSION,
  type ModelManifest,
  PROTOCOL_VERSION,
  type RenderPass,
} from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachModels } from '../models/boot.ts';
import {
  attachModelsRenderBridge,
  type CraftExternalModelPassTaker,
  type ModelsPassTaker,
  type ModelsPortPayload,
} from '../models/render-bridge.ts';
import { publishCraftTelemetry } from './bridge.ts';
import { attachCraftModels, filterCraftManifest } from './craft-models.ts';

const RAW_MANIFEST =
  Object.values(
    import.meta.glob<string>('../../../../assets/models/manifest.json', {
      eager: true,
      query: '?raw',
      import: 'default',
    }),
  )[0] ?? '';

function parseRepoManifest(): ModelManifest {
  return JSON.parse(RAW_MANIFEST) as ModelManifest;
}

describe('craft/craft-models lazy craft GLB loader (#4854)', () => {
  const stops: Array<() => void> = [];

  afterEach(() => {
    for (const fn of stops.splice(0).reverse()) fn();
    vi.restoreAllMocks();
  });

  it.each(['craft-only', 'full'])(
    '%s retries on a new mount, not every tick, and clears on ring change',
    async (path) => {
      const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
      const handlers = new Map<string, (m: unknown) => void>();
      const app = {
        spec,
        readLiveView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 4 }, look: [1, 0] }),
        sim: {
          on: (type: string, cb: (m: unknown) => void) => {
            handlers.set(type, cb);
          },
        },
        onRingChange: (cb: (m: unknown) => void) => {
          handlers.set('ring', cb);
        },
      } as unknown as App;
      let ids: string[] = [];
      let instance: string | undefined;
      const renderPort = {
        postMessage(payload: ModelsPortPayload) {
          if (payload.type === 'setManifest') ids = payload.manifest.models.map((m) => m.id);
          if (payload.type === 'setInstances') {
            instance = ids[payload.packed[MODEL_INSTANCE_FIELD.modelIndex] ?? -1];
          }
        },
        close() {},
      } as unknown as MessagePort;
      const fetchManifest = vi
        .fn(async (): Promise<ModelManifest | null> => parseRepoManifest())
        .mockResolvedValueOnce(null);
      const opts = { renderPort, fetchManifest };
      const ctrl =
        path === 'full'
          ? attachModels(app, {
              ...opts,
              maxInstances: 1,
              radiusM: 256,
              queryModelSites: (_ctx, key) => ({
                key,
                sites: [
                  {
                    modelKind: 'ruin',
                    pos: { ts0: 0, s: 25, u: 0, h: 4 },
                    yawRad: 0,
                    scale: 1,
                    seed: 5,
                  },
                ],
              }),
            })
          : attachCraftModels(app, opts);
      stops.push(() => ctrl.stop());
      const mount = () => handlers.get('craft')?.({ tier: 'ship', mounted: true });
      if (path === 'craft-only') mount();
      await ctrl.ready;
      if (path === 'craft-only') {
        mount();
        await Promise.resolve();
        expect(fetchManifest).toHaveBeenCalledTimes(1);
        handlers.get('craft')?.({ tier: 'none', mounted: false });
      }
      mount();
      await vi.waitFor(() => expect(ctrl.refresh()).toBe(1));
      expect(fetchManifest).toHaveBeenCalledTimes(2);
      expect(instance).toBe('craft/personal-ship'); // Hull wins even at full capacity.
      const pos = { ts0: 0, s: 0, u: 0, h: 4 };
      handlers.get('view')?.({ mode: 'fly', pos });
      mount(); // Paused sim telemetry still reports the equipped tier.
      expect(ctrl.refresh()).toBe(path === 'full' ? 1 : 0);
      expect(instance).not.toBe('craft/personal-ship');
      handlers.get('view')?.({ mode: 'walk', pos });
      expect(instance).toBe('craft/personal-ship');
      handlers.get('ring')?.({ spec: ringSpecFromName('blue-moon').spec });
      expect(instance).not.toBe('craft/personal-ship');
      mount();
      expect(instance).toBe('craft/personal-ship');
    },
  );

  it('ships valid Lancer (flycycle) & Swept Delta Cruiser (personal-ship) entries in manifest.json and strips ruins/stations in filterCraftManifest', () => {
    expect(RAW_MANIFEST.length).toBeGreaterThan(100);
    const manifestJson = parseRepoManifest();
    expect(manifestJson.version).toBe(MODEL_MANIFEST_VERSION);

    const craftOnly = filterCraftManifest(manifestJson);
    expect(craftOnly).not.toBeNull();
    if (!craftOnly) return;

    expect(craftOnly.models.every((m) => m.kind === 'craft')).toBe(true);
    const flycycle = craftOnly.models.find((m) => m.id === 'craft/flycycle');
    const ship = craftOnly.models.find((m) => m.id === 'craft/personal-ship');
    expect(flycycle?.file).toMatch(/^craft\/flycycle\/flycycle\.[0-9a-f]+\.glb$/);
    expect(flycycle?.vertexCount).toBe(8683);
    expect(ship?.file).toMatch(/^craft\/personal-ship\/personal-ship\.[0-9a-f]+\.glb$/);
    expect(ship?.vertexCount).toBe(3486);
    expect(craftOnly.models.some((m) => m.kind === 'ruin' || m.kind === 'station')).toBe(false);
    expect(filterCraftManifest(null)).toBeNull();
  });

  it('streams ONLY active mounted Flycycle / Ship instances onto ModelPass + disables 2D CraftPass silhouette without loading ruins/stations', async () => {
    const manifestJson = parseRepoManifest();
    const channel = new MessageChannel();
    const workerScope = new EventTarget();
    const hooks = attachModelsRenderBridge(workerScope as unknown as Worker);

    let lastManifestCount = 0;
    let lastInstanceCount = 0;
    let lastPacked = new Float32Array(0);
    const externalTiers = new Map<string, boolean>();

    const fakeModelPass: RenderPass & ModelsPassTaker = {
      name: 'models',
      order: 230,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setManifest(m) {
        lastManifestCount = m.models.length;
      },
      setInstances(packed, count) {
        lastPacked = new Float32Array(packed);
        lastInstanceCount = count;
      },
    };
    const fakeCraftPass: RenderPass & CraftExternalModelPassTaker = {
      name: 'craft',
      order: 330,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setExternalModelTier(tier, active) {
        externalTiers.set(tier, active);
      },
    };

    const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    workerScope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardModelsPort: true, port: channel.port2 },
      }),
    );
    hooks.onPasses?.([fakeModelPass, fakeCraftPass], spec);

    const simHandlers = new Map<string, Set<(msg: unknown) => void>>();
    const app = {
      spec,
      flags: ['craft'],
      readLiveView: () => ({
        pos: { ts0: 0, s: 100, u: 0, h: 12 },
        look: [0.5, 0],
        timeS: 1,
        mode: 'walk',
      }),
      sim: {
        on(type: string, fn: (msg: unknown) => void) {
          let set = simHandlers.get(type);
          if (!set) {
            set = new Set();
            simHandlers.set(type, set);
          }
          set.add(fn);
          return () => set?.delete(fn);
        },
      },
      render: { send: vi.fn() },
    } as unknown as App;

    const fetchManifest = vi.fn(async () => manifestJson);
    const ctrl = attachCraftModels(app, {
      renderPort: channel.port1,
      fetchManifest,
    });
    stops.push(() => ctrl.stop());
    await ctrl.ready;

    // Defer even manifest.json network fetch & external tier setup until Flycycle/Ship mounts.
    expect(fetchManifest).not.toHaveBeenCalled();
    expect(lastInstanceCount).toBe(0);

    // Mount Flycycle -> loads filtered manifest once + emits 1 Lancer instance.
    publishCraftTelemetry(app, {
      tier: 'flycycle',
      mounted: true,
      speedMps: 40,
      velS: 40,
      velU: 0,
      velH: 0,
      altAglM: 12,
      energy: 1,
      boostActive: false,
      overWater: false,
      grounded: false,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: false,
    });

    await vi.waitFor(
      () => {
        expect(fetchManifest).toHaveBeenCalledTimes(1);
        expect(externalTiers.get('flycycle')).toBe(true);
        expect(externalTiers.get('ship')).toBe(true);
        expect(lastInstanceCount).toBe(1);
      },
      { interval: 5 },
    );
    const craftOnlyCount = manifestJson.models.filter((m) => m.kind === 'craft').length;
    expect(lastManifestCount).toBe(craftOnlyCount);
    const craftOnlyManifest = filterCraftManifest(manifestJson) as ModelManifest;
    const flyIdx = craftOnlyManifest.models.findIndex((m) => m.id === 'craft/flycycle');
    const shipIdx = craftOnlyManifest.models.findIndex((m) => m.id === 'craft/personal-ship');
    expect(lastPacked[MODEL_INSTANCE_FIELD.modelIndex]).toBe(flyIdx);

    // Switch to Ship via sim craft event -> Swept Delta Cruiser instance without refetching manifest!
    for (const fn of simHandlers.get('craft') ?? []) {
      fn({ v: PROTOCOL_VERSION, type: 'craft', tier: 'ship', mounted: true });
    }
    await vi.waitFor(
      () => {
        expect(lastPacked[MODEL_INSTANCE_FIELD.modelIndex]).toBe(shipIdx);
      },
      { interval: 5 },
    );
    expect(fetchManifest).toHaveBeenCalledTimes(1);

    // Dismount cleanly restores 0 ModelPass instances.
    for (const fn of simHandlers.get('craft') ?? []) {
      fn({ v: PROTOCOL_VERSION, type: 'craft', tier: 'none', mounted: false });
    }
    await vi.waitFor(
      () => {
        expect(lastInstanceCount).toBe(0);
      },
      { interval: 5 },
    );

    ctrl.stop();
    await vi.waitFor(
      () => {
        expect(externalTiers.get('flycycle')).toBe(false);
        expect(externalTiers.get('ship')).toBe(false);
      },
      { interval: 5 },
    );
  });
});
