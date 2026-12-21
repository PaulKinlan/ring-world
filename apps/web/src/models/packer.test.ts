import { formatAddress, parseAddress } from '@arcward/address';
import {
  absS,
  fromAbsS,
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
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { MODEL_SITE_TILE_LEVEL, modelSitesFor, ringContext } from '@arcward/worldgen';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { clearCraftTelemetry, publishCraftTelemetry } from '../craft/bridge.ts';
import { placeFromAddress, sectorOf } from '../world.ts';
import { attachModels, DEFAULT_MODELS_BASE_URL } from './boot.ts';
import {
  appendCraftModelInstance,
  CRAFT_MODEL_PLACEMENT,
  computeModelFade,
  indexModelManifest,
  MODELS_DRAW_DISTANCE_M,
  MODELS_FADE_START_M,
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

  it('computes smooth draw-distance fade and extends default 2.0 km horizon without LRU eviction (#5375)', () => {
    expect(MODELS_DRAW_DISTANCE_M).toBe(2000);
    expect(MODELS_FADE_START_M).toBe(1650);

    expect(computeModelFade(0, 950, 1200)).toBe(1);
    expect(computeModelFade(950, 950, 1200)).toBe(1);
    expect(computeModelFade(1075, 950, 1200)).toBeCloseTo(0.5, 5);
    expect(computeModelFade(1200, 950, 1200)).toBe(0);
    expect(computeModelFade(5000, 950, 1200)).toBe(0);

    // Default 2.0 km packing horizon + 1.65 km fade onset.
    const manifest = makeManifest();
    const great = ringSpecFromName('velvet-ridge', { ringClass: 'great' }).spec;
    const camera: RingPos = { ts0: 0, s: 0, u: 0, h: 10 };
    const site1500: ModelSite = {
      modelKind: 'ruin',
      pos: { ts0: 23, s: 28, u: 0, h: 10 }, // 1500 m
      yawRad: 0,
      scale: 1,
      seed: 0,
    };
    const site1825: ModelSite = {
      modelKind: 'ruin',
      pos: { ts0: 28, s: 33, u: 0, h: 10 }, // 1825 m (midpoint of 1650..2000)
      yawRad: 0,
      scale: 1,
      seed: 0,
    };
    const site2000: ModelSite = {
      modelKind: 'ruin',
      pos: { ts0: 31, s: 16, u: 0, h: 10 }, // 2000 m (culled)
      yawRad: 0,
      scale: 1,
      seed: 0,
    };
    const out = new Float32Array(8 * MODEL_INSTANCE_STRIDE);
    const count = packModelInstancesInto(
      out,
      [site1500, site1825, site2000],
      camera,
      great.circumferenceM,
      manifest,
    );
    expect(count).toBe(2);
    expect(out[MODEL_INSTANCE_FIELD.fade]).toBe(1);
    expect(out[MODEL_INSTANCE_STRIDE + MODEL_INSTANCE_FIELD.fade]).toBeCloseTo(0.5, 5);

    // Default ModelSiteTileCache holds the full 17x17 = 289 tile sweep at 256 m tiles (no LRU thrash).
    const cache = new ModelSiteTileCache((_ctx, key) => ({ key, sites: [] }));
    cache.collectNear(great, { ts0: 100, s: 0, u: 0, h: 10 });
    expect(cache.cachedTileCount).toBe(289);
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
    // Flycycle mesh nose points +z (matching ModelPass +z -> +s forward), so yawOffsetRad === 0.
    expect(CRAFT_MODEL_PLACEMENT.flycycle?.yawOffsetRad).toBe(0);
    expect(out[MODEL_INSTANCE_FIELD.yaw]).toBeCloseTo(0.75, 5);
    expect(out[MODEL_INSTANCE_FIELD.modelIndex]).toBe(2); // craft/flycycle

    const n2 = appendCraftModelInstance(
      out,
      n1,
      { tier: 'ship', mounted: true, yawRad: -0.4 },
      manifest,
    );
    expect(n2).toBe(2);
    const shipPlacement = CRAFT_MODEL_PLACEMENT.ship;
    expect(shipPlacement).toBeDefined();
    if (!shipPlacement) throw new Error('missing ship placement');
    expect(out[MODEL_INSTANCE_STRIDE + MODEL_INSTANCE_FIELD.x]).toBeCloseTo(
      shipPlacement.forwardM * Math.cos(-0.4),
      5,
    );
    expect(out[MODEL_INSTANCE_STRIDE + MODEL_INSTANCE_FIELD.y]).toBeCloseTo(
      shipPlacement.forwardM * Math.sin(-0.4),
      5,
    );
    expect(out[MODEL_INSTANCE_STRIDE + MODEL_INSTANCE_FIELD.z]).toBeCloseTo(shipPlacement.upM, 5);
    expect(out[MODEL_INSTANCE_STRIDE + MODEL_INSTANCE_FIELD.yaw]).toBeCloseTo(
      -0.4 + shipPlacement.yawOffsetRad,
      5,
    );
    expect(out[MODEL_INSTANCE_STRIDE + MODEL_INSTANCE_FIELD.modelIndex]).toBe(3); // craft/personal-ship
  });

  it('aligns +x-forward craft nose with camera forward and keeps the ship hull strictly ahead/below the eye (#1926)', () => {
    const manifest = makeManifest();
    const out = new Float32Array(2 * MODEL_INSTANCE_STRIDE);

    // Mirror ModelPass WGSL `modelToLocal(v, yaw)`: s = v.z, u = v.x, local = (s*c - u*sn, s*sn + u*c, v.y).
    const modelToLocal = (vx: number, vy: number, vz: number, yaw: number) => {
      const c = Math.cos(yaw);
      const sn = Math.sin(yaw);
      return [vz * c - vx * sn, vz * sn + vx * c, vy] as const;
    };

    for (const camYaw of [0, 0.7, Math.PI / 2, -1.25]) {
      const n = appendCraftModelInstance(
        out,
        0,
        { tier: 'ship', mounted: true, yawRad: camYaw },
        manifest,
      );
      expect(n).toBe(1);
      const ix = out[MODEL_INSTANCE_FIELD.x] ?? 0;
      const iy = out[MODEL_INSTANCE_FIELD.y] ?? 0;
      const iz = out[MODEL_INSTANCE_FIELD.z] ?? 0;
      const instYaw = out[MODEL_INSTANCE_FIELD.yaw] ?? 0;

      // Personal Ship nose (+4.5, 0, 0) must point along camera forward (cos(camYaw), sin(camYaw)).
      const nose = modelToLocal(4.5, 0, 0, instYaw);
      expect(nose[0]).toBeCloseTo(4.5 * Math.cos(camYaw), 5);
      expect(nose[1]).toBeCloseTo(4.5 * Math.sin(camYaw), 5);

      // Starboard wingtip (0, 0, -3.1) must point along camera right (-sin(camYaw), cos(camYaw)).
      const starboard = modelToLocal(0, 0, -3.1, instYaw);
      expect(starboard[0]).toBeCloseTo(-3.1 * Math.sin(camYaw), 5);
      expect(starboard[1]).toBeCloseTo(3.1 * Math.cos(camYaw), 5);

      // Tail (-4.5, 2.7, 0) must stay strictly in front of the camera (dot(pos, fwd) > 0) and below eye level (z < 0).
      const tailTop = modelToLocal(-4.5, 2.7, 0, instYaw);
      const fwdDot = (ix + tailTop[0]) * Math.cos(camYaw) + (iy + tailTop[1]) * Math.sin(camYaw);
      expect(fwdDot).toBeGreaterThan(2);
      expect(iz + tailTop[2]).toBeLessThan(0);
    }

    // Non-finite yaw/offset still falls back to finite defaults cleanly.
    const nSafe = appendCraftModelInstance(
      out,
      0,
      {
        tier: 'ship',
        mounted: true,
        yawRad: Number.NaN,
        localOffsetM: [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN],
      },
      manifest,
    );
    expect(nSafe).toBe(1);
    expect(Number.isFinite(out[MODEL_INSTANCE_FIELD.x])).toBe(true);
    expect(Number.isFinite(out[MODEL_INSTANCE_FIELD.y])).toBe(true);
    expect(Number.isFinite(out[MODEL_INSTANCE_FIELD.z])).toBe(true);
    expect(Number.isFinite(out[MODEL_INSTANCE_FIELD.yaw])).toBe(true);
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

    const receivedManifests: Array<{ manifest: ModelManifest; baseUrl?: string }> = [];
    const receivedCounts: number[] = [];
    const origins: unknown[] = [];
    const fakePass: RenderPass & ModelsPassTaker = {
      name: 'models',
      order: 230,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setManifest(m, opts) {
        receivedManifests.push({ manifest: m, baseUrl: opts?.baseUrl });
      },
      setInstances(_packed, count, origin) {
        receivedCounts.push(count);
        origins.push(origin);
      },
    };

    const channel = new MessageChannel();
    let portDeliveries = 0;
    const onPortMsg = (): void => {
      portDeliveries++;
    };
    try {
      scopeTarget.dispatchEvent(
        new MessageEvent('message', {
          data: { __arcwardModelsPort: true, port: channel.port2 },
        }),
      );
      channel.port2.addEventListener('message', onPortMsg);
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
      await vi.waitFor(
        () => {
          expect(receivedManifests).toHaveLength(1);
          expect(receivedCounts.at(-1)).toBe(1);
        },
        { interval: 1, timeout: 5_000 },
      );

      expect(ctrl.getStats().ringKey).toBe(ringKey(specA));
      expect(ctrl.getStats().instanceCount).toBe(1);
      expect(receivedManifests[0]?.baseUrl).toBe(DEFAULT_MODELS_BASE_URL);

      // Device recovery replays both manifest (with baseUrl) and latest batch cleanly.
      hooks.onPasses?.([fakePass], specA);
      expect(receivedManifests).toHaveLength(2);
      expect(receivedManifests[1]?.baseUrl).toBe(DEFAULT_MODELS_BASE_URL);
      expect(receivedCounts.at(-1)).toBe(1);

      expect(origins.at(-1)).toEqual({ ...currentPos, worldCount: 1 });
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
      await vi.waitFor(() => expect(receivedCounts.at(-1)).toBe(2), {
        interval: 1,
        timeout: 5_000,
      });
      expect(ctrl.getStats().instanceCount).toBe(2);
      expect(origins.at(-1)).toEqual({ ...currentPos, worldCount: 1 });

      // Switching craft via publishCraftTelemetry bridge updates the mounted craft too.
      const beforeShip = portDeliveries;
      publishCraftTelemetry(fakeApp as App, {
        tier: 'ship',
        mounted: true,
        speedMps: 40,
        velS: 40,
        velU: 0,
        velH: 0,
        altAglM: 12,
        energy: 0.9,
        boostActive: false,
        overWater: false,
        grounded: false,
        airDensity: 1,
        effectiveG: 1,
        rollRad: 0,
        reducedMotion: false,
      });
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThan(beforeShip), {
        interval: 1,
        timeout: 5_000,
      });
      expect(ctrl.getStats().instanceCount).toBe(2);
      clearCraftTelemetry(fakeApp as App);

      ctrl.stop();
      await vi.waitFor(() => expect(receivedCounts.at(-1)).toBe(0), {
        interval: 1,
        timeout: 5_000,
      });
    } finally {
      channel.port2.removeEventListener('message', onPortMsg);
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('finds real deterministic worldgen ruins and packs camera-relative instances on three rings', async () => {
    const manifest = makeManifest();
    expect(manifest.version).toBe(MODEL_MANIFEST_VERSION);
    expect(manifest.models.some((m) => m.kind === 'ruin')).toBe(true);

    const rings = [
      { name: 'amber-hollow', ringClass: 'tuned' as const, t: 0.4 },
      { name: 'kulnon-berosrus', ringClass: 'small' as const, t: 0.42 },
      { name: 'velvet-ridge', ringClass: 'great' as const, t: 0.38 },
    ];

    const out = new Float32Array(256 * MODEL_INSTANCE_STRIDE);

    for (const cfg of rings) {
      const spec = ringSpecFromName(cfg.name, { ringClass: cfg.ringClass }).spec;
      const ctx = ringContext(spec);
      let found: ModelSite | null = null;
      // Search 2048 m cluster cells (level 5) for a deterministic multi-ruin cluster, then verify level-2 tile cache hits it.
      outer: for (let ts = 0; ts < 256; ts++) {
        for (let tu = -6; tu <= 6; tu++) {
          const res = modelSitesFor(ctx, { level: 5, ts, tu });
          const ruins = res.sites.filter((s) => s.modelKind === 'ruin');
          if (ruins.length >= 2) {
            found = ruins[0] ?? null;
            break outer;
          }
          if (!found && ruins.length > 0) {
            found = ruins[0] ?? null;
          }
        }
      }
      expect(found).not.toBeNull();
      if (!found) continue;

      // Stand 28 m behind the ruin along -s facing +s (yaw 0) and build a round-trippable address.
      const ruinS = absS(found.pos);
      const standPos = fromAbsS(ruinS - 28, spec.circumferenceM, found.pos.u, found.pos.h + 2);
      const sec = sectorOf(spec, standPos);
      const url = formatAddress({
        ring: cfg.name,
        sector: sec.sector,
        x: sec.x,
        y: sec.y,
        t: cfg.t,
        look: [0, -4],
        overrides: { ringClass: cfg.ringClass },
        flags: ['models'],
      });
      const parsed = parseAddress(url);
      expect('error' in parsed).toBe(false);
      if ('error' in parsed) continue;
      const placed = placeFromAddress(spec, parsed);
      expect(placed).not.toBeNull();
      if (!placed) continue;

      const cache = new ModelSiteTileCache(modelSitesFor, {
        tileLevel: MODEL_SITE_TILE_LEVEL,
        radiusM: 512,
      });
      const nearby = cache.collectNear(spec, { ...placed.pos, h: found.pos.h + 2 });
      const count = packModelInstancesInto(
        out,
        nearby,
        { ...placed.pos, h: found.pos.h + 2 },
        spec.circumferenceM,
        manifest,
      );
      expect(count).toBeGreaterThanOrEqual(1);
      for (let i = 0; i < count; i++) {
        const base = i * MODEL_INSTANCE_STRIDE;
        expect(Number.isFinite(out[base + MODEL_INSTANCE_FIELD.x])).toBe(true);
        expect(Number.isFinite(out[base + MODEL_INSTANCE_FIELD.y])).toBe(true);
        expect(Number.isFinite(out[base + MODEL_INSTANCE_FIELD.z])).toBe(true);
        const idx = out[base + MODEL_INSTANCE_FIELD.modelIndex] as number;
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(manifest.models.length);
      }
      console.log(
        `[models-demo] ${cfg.name} (${cfg.ringClass}): ${url} -> ${count} nearby ruin(s)`,
      );
    }

    // Budget check (1.0 ms per tile real budget; 10x CI margin via measureBudget).
    const tunedSpec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const tunedCtx = ringContext(tunedSpec);
    let tileIdx = 0;
    const tilesPerRound = 16;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < tilesPerRound; i++) {
          modelSitesFor(tunedCtx, { level: MODEL_SITE_TILE_LEVEL, ts: tileIdx++, tu: 0 });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perTileMs = m.normalisedMs / tilesPerRound;
    console.log(
      `[models-perf] modelSitesFor best=${(m.ms / tilesPerRound).toFixed(4)}ms/tile normalised=${perTileMs.toFixed(4)}ms/tile (budget 1.0ms/tile, runnerFactor=${m.runnerFactor.toFixed(2)})`,
    );
    expect(perTileMs).toBeLessThan(1.0 * 10);
  });
});
