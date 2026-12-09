import {
  MODEL_INSTANCE_FIELD,
  MODEL_INSTANCE_STRIDE,
  MODEL_MANIFEST_VERSION,
  type ModelManifest,
  type ModelSite,
  type RenderPass,
  type RingPos,
  type SimToMain,
  TILE_BASE_M,
  type WorkerScope,
} from '@arcward/core';
import { obs, setTelemetry } from '@arcward/obs';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachModels } from './boot.ts';
import {
  appendCraftModelInstance,
  computeModelFade,
  indexModelManifest,
  packModelInstancesInto,
  selectModelIndexForSite,
} from './packer.ts';
import { attachModelsRenderBridge, type ModelsPassTaker } from './render-bridge.ts';
import { ModelSiteTileCache } from './tile-cache.ts';

function makeManifest(): ModelManifest {
  const bounds = { min: [-2, 0, -2], max: [2, 6, 2], radius: 4 } as const;
  const lods = [
    { firstIndex: 0, indexCount: 120, maxDistanceM: 80 },
    { firstIndex: 120, indexCount: 60, maxDistanceM: 320 },
    { firstIndex: 180, indexCount: 24, maxDistanceM: 1200 },
  ] as const;
  return {
    version: MODEL_MANIFEST_VERSION,
    models: [
      {
        id: 'ruin/arch',
        kind: 'ruin',
        file: 'ruin/arch.11111111.glb',
        bytes: 4096,
        vertexCount: 48,
        lods,
        boundsM: bounds,
        materials: ['stone'],
      },
      {
        id: 'ruin/tower',
        kind: 'ruin',
        file: 'ruin/tower.22222222.glb',
        bytes: 8192,
        vertexCount: 96,
        lods,
        boundsM: bounds,
        materials: ['stone', 'metal'],
      },
      {
        id: 'craft/flycycle',
        kind: 'craft',
        file: 'craft/flycycle.33333333.glb',
        bytes: 6144,
        vertexCount: 72,
        lods,
        boundsM: bounds,
        materials: ['metal', 'glass'],
      },
      {
        id: 'craft/personal-ship',
        kind: 'craft',
        file: 'craft/personal-ship.44444444.glb',
        bytes: 12288,
        vertexCount: 144,
        lods,
        boundsM: bounds,
        materials: ['metal', 'glass'],
      },
    ],
  };
}

beforeEach(() => {
  setTelemetry(false);
});

describe('models/packer', () => {
  it('selects deterministic model indices by kind and seed', () => {
    const manifest = makeManifest();
    const index = indexModelManifest(manifest);
    expect(selectModelIndexForSite({ modelKind: 'ruin', seed: 0 }, index)).toBe(0);
    expect(selectModelIndexForSite({ modelKind: 'ruin', seed: 1 }, index)).toBe(1);
    expect(selectModelIndexForSite({ modelKind: 'ruin', seed: 2 }, index)).toBe(0);
    expect(selectModelIndexForSite({ modelKind: 'station', seed: 42 }, index)).toBe(-1);
  });

  it('computes smooth draw-distance fade', () => {
    expect(computeModelFade(0, 950, 1200)).toBe(1);
    expect(computeModelFade(950, 950, 1200)).toBe(1);
    expect(computeModelFade(1075, 950, 1200)).toBeCloseTo(0.5, 5);
    expect(computeModelFade(1200, 950, 1200)).toBe(0);
    expect(computeModelFade(5000, 950, 1200)).toBe(0);
  });

  it('packs camera-relative instances across great-ring wrap seam in (x=+s, y=+u, z=+h) frame', () => {
    const manifest = makeManifest();
    const great = ringSpecFromName('velvet-ridge', { ringClass: 'great' }).spec;
    const totalTiles = great.circumferenceM / TILE_BASE_M;
    // Camera 20 m short of the wrap seam; ruin 15 m past the wrap seam => +35 m along +s!
    const camera: RingPos = { ts0: totalTiles - 1, s: 44, u: 100, h: 12 };
    const ruinNear: ModelSite = {
      modelKind: 'ruin',
      pos: { ts0: 0, s: 15, u: 125, h: 17 },
      yawRad: 1.25,
      scale: 1.5,
      seed: 0x0001_8001,
    };
    const ruinTooFar: ModelSite = {
      modelKind: 'ruin',
      pos: { ts0: 50, s: 0, u: 100, h: 12 },
      yawRad: 0,
      scale: 1,
      seed: 7,
    };

    const out = new Float32Array(16 * MODEL_INSTANCE_STRIDE);
    const count = packModelInstancesInto(
      out,
      [ruinNear, ruinTooFar],
      camera,
      great.circumferenceM,
      manifest,
    );

    expect(count).toBe(1);
    expect(out[MODEL_INSTANCE_FIELD.x]).toBeCloseTo(35, 4);
    expect(out[MODEL_INSTANCE_FIELD.y]).toBeCloseTo(25, 4);
    expect(out[MODEL_INSTANCE_FIELD.z]).toBeCloseTo(5, 4);
    expect(out[MODEL_INSTANCE_FIELD.yaw]).toBeCloseTo(1.25, 5);
    expect(out[MODEL_INSTANCE_FIELD.scale]).toBeCloseTo(1.5, 5);
    expect(out[MODEL_INSTANCE_FIELD.modelIndex]).toBe(1); // odd seed -> ruin/tower
    expect(out[MODEL_INSTANCE_FIELD.tintSeed]).toBeCloseTo(0x8001 / 0xffff, 5);
    expect(out[MODEL_INSTANCE_FIELD.fade]).toBe(1);
  });

  it('appends mounted Flycycle / Personal Ship craft instances when manifest provides them', () => {
    const manifest = makeManifest();
    const out = new Float32Array(4 * MODEL_INSTANCE_STRIDE);

    const n0 = appendCraftModelInstance(
      out,
      0,
      { tier: 'flycycle', mounted: false, yawRad: 0.5 },
      manifest,
    );
    expect(n0).toBe(0);

    const n1 = appendCraftModelInstance(
      out,
      0,
      { tier: 'flycycle', mounted: true, yawRad: 0.75, localOffsetM: [1, -0.5, -1.4] },
      manifest,
    );
    expect(n1).toBe(1);
    expect(out[MODEL_INSTANCE_FIELD.x]).toBeCloseTo(1, 5);
    expect(out[MODEL_INSTANCE_FIELD.y]).toBeCloseTo(-0.5, 5);
    expect(out[MODEL_INSTANCE_FIELD.z]).toBeCloseTo(-1.4, 5);
    expect(out[MODEL_INSTANCE_FIELD.yaw]).toBeCloseTo(0.75, 5);
    expect(out[MODEL_INSTANCE_FIELD.modelIndex]).toBe(2); // craft/flycycle

    const n2 = appendCraftModelInstance(
      out,
      n1,
      { tier: 'ship', mounted: true, yawRad: -0.4 },
      manifest,
    );
    expect(n2).toBe(2);
    expect(out[MODEL_INSTANCE_STRIDE + MODEL_INSTANCE_FIELD.modelIndex]).toBe(3); // craft/personal-ship
  });
});

describe('models/tile-cache', () => {
  it('caches queried tiles, enforces LRU cap, resets on ring switch, and records modelSitesMs', () => {
    const specA = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const specB = ringSpecFromName('kulnon-berosrus', { ringClass: 'small' }).spec;
    let queryCalls = 0;
    let fakeClockMs = 100;

    const cache = new ModelSiteTileCache(
      (_ctx, key) => {
        queryCalls++;
        fakeClockMs += 0.25;
        return {
          key,
          sites: [
            {
              modelKind: 'ruin',
              pos: { ts0: key.ts * 4, s: 10, u: key.tu * 256 + 10, h: 5 },
              yawRad: 0,
              scale: 1,
              seed: (key.ts * 31 + key.tu) >>> 0,
            },
          ],
        };
      },
      { tileLevel: 2, radiusM: 256, maxTiles: 6, nowMs: () => fakeClockMs },
    );

    const beforeCount = obs.hist('modelSitesMs').count;
    const origin: RingPos = { ts0: 100, s: 0, u: 0, h: 10 };
    const first = cache.collectNear(specA, origin);
    expect(first.length).toBeGreaterThan(0);
    expect(cache.cachedTileCount).toBeLessThanOrEqual(6);
    expect(obs.hist('modelSitesMs').count - beforeCount).toBe(queryCalls);

    // Switching ring clears the cache cleanly and queries for specB.
    const callsBeforeSwitch = queryCalls;
    cache.collectNear(specB, origin);
    expect(queryCalls).toBeGreaterThan(callsBeforeSwitch);
  });
});

describe('models/render-bridge & boot', () => {
  it('replays manifest and packed instances on device recovery and clears on ring switch', async () => {
    const specA = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const specB = ringSpecFromName('kulnon-berosrus', { ringClass: 'small' }).spec;
    const manifest = makeManifest();

    const scopeTarget = new EventTarget();
    const hooks = attachModelsRenderBridge(
      scopeTarget as unknown as Pick<WorkerScope, 'addEventListener'>,
    );

    const receivedManifests: ModelManifest[] = [];
    const receivedCounts: number[] = [];
    const fakePass: RenderPass & ModelsPassTaker = {
      name: 'models',
      order: 230,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setManifest(m) {
        receivedManifests.push(m);
      },
      setInstances(_packed, count) {
        receivedCounts.push(count);
      },
    };

    const channel = new MessageChannel();
    try {
      scopeTarget.dispatchEvent(
        new MessageEvent('message', {
          data: { __arcwardModelsPort: true, port: channel.port2 },
        }),
      );
      hooks.onPasses?.([fakePass], specA);

      const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();
      const craftListeners = new Set<(m: Extract<SimToMain, { type: 'craft' }>) => void>();
      let currentPos: RingPos = { ts0: 10, s: 0, u: 0, h: 10 };

      const fakeApp: Pick<
        App,
        'spec' | 'sim' | 'address' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
      > = {
        spec: specA,
        sim: {
          on(type: string, cb: (m: never) => void) {
            if (type === 'view') {
              viewListeners.add(cb as (m: Extract<SimToMain, { type: 'view' }>) => void);
              return () =>
                viewListeners.delete(cb as (m: Extract<SimToMain, { type: 'view' }>) => void);
            }
            if (type === 'craft') {
              craftListeners.add(cb as (m: Extract<SimToMain, { type: 'craft' }>) => void);
              return () =>
                craftListeners.delete(cb as (m: Extract<SimToMain, { type: 'craft' }>) => void);
            }
            return () => {};
          },
        } as unknown as NonNullable<App['sim']>,
        address: { ring: specA.name, overrides: { ringClass: 'small' }, flags: ['models'] },
        readLiveView: () => ({ tick: 1, pos: currentPos, look: [0, 0] }),
        readCurrentView: () => ({ pos: currentPos, look: [0, 0], timeS: 0, mode: 'walk' }),
        onRingChange: () => () => {},
      };

      const ctrl = attachModels(fakeApp, {
        renderPort: channel.port1,
        fetchManifest: async () => manifest,
        tileLevel: 2,
        radiusM: 256,
        queryModelSites: (_ctx, key) => ({
          key,
          sites:
            key.ts === 2 && key.tu === 0
              ? [
                  {
                    modelKind: 'ruin',
                    pos: { ts0: 10, s: 25, u: 0, h: 10 },
                    yawRad: 0,
                    scale: 1,
                    seed: 5,
                  },
                ]
              : [],
        }),
      });

      await ctrl.ready;
      await new Promise((r) => setTimeout(r, 20));

      expect(ctrl.getStats().ringKey).toBe(ringKey(specA));
      expect(ctrl.getStats().instanceCount).toBe(1);
      expect(receivedManifests).toHaveLength(1);
      expect(receivedCounts.at(-1)).toBe(1);

      // Device recovery replays both manifest and latest batch cleanly.
      hooks.onPasses?.([fakePass], specA);
      expect(receivedManifests).toHaveLength(2);
      expect(receivedCounts.at(-1)).toBe(1);

      // Switching ring in the render worker clears stale specA instances immediately.
      hooks.onRing?.(specB);
      expect(receivedCounts.at(-1)).toBe(0);

      // Mounting Flycycle increments packed instances to 2 (1 ruin + 1 flycycle).
      hooks.onRing?.(specA);
      currentPos = { ts0: 10, s: 1, u: 0, h: 10 };
      for (const cb of craftListeners) {
        cb({
          v: 1,
          type: 'craft',
          tier: 'flycycle',
          mounted: true,
          speedMps: 15,
          velS: 15,
          velU: 0,
          velH: 0,
          altAglM: 2,
          energy: 1,
          boostActive: false,
          overWater: false,
          grounded: false,
          airDensity: 1,
          effectiveG: 1,
          rollRad: 0,
          reducedMotion: false,
        });
      }
      await new Promise((r) => setTimeout(r, 20));
      expect(ctrl.getStats().instanceCount).toBe(2);
      expect(receivedCounts.at(-1)).toBe(2);

      ctrl.stop();
      await new Promise((r) => setTimeout(r, 20));
      expect(receivedCounts.at(-1)).toBe(0);
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });
});
