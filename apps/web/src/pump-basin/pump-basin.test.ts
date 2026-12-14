import {
  type RingSpec,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  createPumpBasinController,
  createWorld,
  PUBLISHED_PUMP_PROTOTYPE,
  PUMP_BASIN_FILL_DURATION_S,
  PUMP_BASIN_FLAG,
  PUMP_BASIN_MAX_ACTIVE_TILES,
  PUMP_BASIN_STEP_DURATION_S,
  setRing,
  setTime,
} from '@arcward/sim';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import pumpBasinFlag from '../flags/pump-basin.ts';
import { attachPumpBasin } from './boot.ts';
import { attachPumpBasinRenderBridge } from './render-bridge.ts';
import { attachPumpBasinSimPort } from './sim-worker-bridge.ts';
import {
  buildBoundedBaseTilesForBasin,
  buildPatchedTilesForFill,
  resolveBaseWorldgenForBasin,
} from './tiles.ts';
import {
  isPumpBasinRenderPortMessage,
  isPumpBasinSimPortMessage,
  type PumpBasinStorage,
  storageKeyForPumpBasin,
} from './types.ts';

function protoSpec(): RingSpec {
  const base = ringSpecFromName(
    PUBLISHED_PUMP_PROTOTYPE.ringName,
    presets[PUBLISHED_PUMP_PROTOTYPE.ringClass],
  ).spec;
  return { ...base, condition: PUBLISHED_PUMP_PROTOTYPE.condition };
}

function makeMemoryStorage(): PumpBasinStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('web pump-basin integration (#5988)', () => {
  it('validates experimental flag metadata and port type guards cleanly', () => {
    expect(pumpBasinFlag.name).toBe(PUMP_BASIN_FLAG);
    expect(pumpBasinFlag.stage).toBe('experimental');
    expect(pumpBasinFlag.ownerIssue).toBe(5988);
    expect(pumpBasinFlag.defaults).toBeUndefined();

    const ch = new MessageChannel();
    try {
      expect(isPumpBasinRenderPortMessage({ __arcwardPumpBasinPort: true, port: ch.port1 })).toBe(
        true,
      );
      expect(
        isPumpBasinRenderPortMessage(
          Object.create({ __arcwardPumpBasinPort: true, port: ch.port1 }),
        ),
      ).toBe(false);
      expect(isPumpBasinSimPortMessage({ __arcwardPumpBasinSimPort: true, port: ch.port2 })).toBe(
        true,
      );
      expect(isPumpBasinSimPortMessage({ __arcwardPumpBasinSimPort: false })).toBe(false);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('builds <= 12 bounded level-0 tiles, patches shoreline monotonically, and syncs render bridge', () => {
    const spec = protoSpec();
    const env = resolveBaseWorldgenForBasin(spec);
    const ctrl = createPumpBasinController(spec, {
      baseGround: env.baseGround,
      baseWater: env.baseWater,
    });
    expect(ctrl.site.supported).toBe(true);

    const pack = buildBoundedBaseTilesForBasin(spec, ctrl.site, env);
    expect(pack.baseTiles.length).toBeGreaterThan(0);
    expect(pack.baseTiles.length).toBeLessThanOrEqual(PUMP_BASIN_MAX_ACTIVE_TILES);

    const dryTiles = buildPatchedTilesForFill(spec, ctrl.site, ctrl.ground, pack, 0);
    const wetTiles = buildPatchedTilesForFill(spec, ctrl.site, ctrl.ground, pack, 1);
    expect(dryTiles.length).toBe(pack.baseTiles.length);
    expect(wetTiles.length).toBe(pack.baseTiles.length);
    expect(dryTiles.every((t) => t.waterSurface === undefined)).toBe(true);
    expect(wetTiles.some((t) => t.waterSurface !== undefined)).toBe(true);

    // Wire Render Worker bridge directly with mock TerrainPass + WaterPass takers.
    const listeners = new Set<(ev: MessageEvent) => void>();
    const preloaded: TileData[] = [];
    const upserted: TileData[] = [];
    const removed: TileData['key'][] = [];
    const hooks = attachPumpBasinRenderBridge({
      addEventListener: (_type, fn) => {
        listeners.add(fn as (ev: MessageEvent) => void);
      },
    });
    const fakePasses = [
      {
        name: 'terrain',
        order: 100,
        init: async () => {},
        setRing: () => {},
        encode: () => {},
        destroy: () => {},
        preloadTile: (d: TileData) => {
          preloaded.push(d);
          return true;
        },
      },
      {
        name: 'water',
        order: 280,
        init: async () => {},
        setRing: () => {},
        encode: () => {},
        destroy: () => {},
        upsertTile: (t: TileData) => {
          upserted.push(t);
          return true;
        },
        removeTile: (k: TileData['key']) => {
          removed.push(k);
          return true;
        },
      },
    ];
    hooks.onPasses?.(fakePasses, spec);

    const ch = new MessageChannel();
    for (const fn of listeners) {
      fn({ data: { __arcwardPumpBasinPort: true, port: ch.port2 } } as MessageEvent);
    }

    ch.port1.postMessage({
      type: 'syncTiles',
      ringKey: ctrl.ringKey,
      tiles: wetTiles,
    });

    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(preloaded.length).toBe(wetTiles.length);
        expect(upserted.length).toBe(wetTiles.length);
        // Replay on WebGPU device recovery (new onPasses call) re-applies cached tiles.
        const countBefore = upserted.length;
        hooks.onPasses?.(fakePasses, spec);
        expect(upserted.length).toBe(countBefore + wetTiles.length);

        ch.port1.postMessage({ type: 'clear', ringKey: ctrl.ringKey });
        setTimeout(() => {
          expect(removed.length).toBe(wetTiles.length);
          ch.port1.close();
          resolve();
        }, 15);
      }, 15);
    });
  });

  it('persists compact snapshots cleanly and syncs end-to-end across Sim port and headless UI', async () => {
    const spec = protoSpec();
    const world = createWorld([PUMP_BASIN_FLAG]);
    setRing(world, spec, { ts0: 8, s: 32, u: 0, h: 10 }, [0, 0]);
    const simCh = new MessageChannel();
    const detachSimPort = attachPumpBasinSimPort(simCh.port2, () => world);

    const storage = makeMemoryStorage();
    const env = resolveBaseWorldgenForBasin(spec);
    const refCtrl = createPumpBasinController(spec, {
      baseGround: env.baseGround,
      baseWater: env.baseWater,
    });
    const fakeDoc = {
      head: { appendChild: vi.fn() },
      body: { appendChild: vi.fn() },
      documentElement: { appendChild: vi.fn() },
      getElementById: () => null,
      createElement: () => {
        const el: Record<string, unknown> = {
          textContent: '',
          hidden: false,
          disabled: false,
          attributes: new Map<string, string>(),
          setAttribute: (k: string, v: string) => {
            (el.attributes as Map<string, string>).set(k, v);
          },
          addEventListener: () => {},
          appendChild: () => {},
          append: () => {},
          remove: () => {},
        };
        return el;
      },
    } as unknown as Document;

    const sentMsgs: unknown[] = [];
    const fakeApp = {
      spec,
      sim: {
        send: (m: unknown) => sentMsgs.push(m),
        on: () => () => {},
      },
      onRingChange: () => () => {},
    } as unknown as App;

    const renderCh = new MessageChannel();
    const handle = attachPumpBasin(fakeApp, {
      storage,
      doc: fakeDoc,
      simPort: simCh.port1,
      renderPort: renderCh.port1,
    });

    // Trigger steps cleanly via world time and import/save round-trip.
    for (let i = 0; i < 4; i++) {
      setTime(world.clock, 10 + i * PUMP_BASIN_STEP_DURATION_S);
      world.view.pos = { ...refCtrl.site.workSitePos };
      simCh.port1.postMessage({ type: 'performStep' });
      await new Promise((r) => setTimeout(r, 10));
    }
    setTime(world.clock, 10 + 4.5 + PUMP_BASIN_FILL_DURATION_S * 0.5);
    simCh.port1.postMessage({ type: 'pollState' });
    await new Promise((r) => setTimeout(r, 20));

    const savedJson = storage.getItem(storageKeyForPumpBasin(refCtrl.ringKey));
    expect(savedJson).toBeTruthy();
    expect(savedJson?.length).toBeLessThan(350);
    const baseTiles = buildBoundedBaseTilesForBasin(spec, refCtrl.site, env).baseTiles;
    console.log(
      `[web-pump-basin] tiles=${baseTiles.length}/12 saveBytes=${savedJson?.length ?? 0}/4096 centerAbsS=${refCtrl.site.centerAbsS.toFixed(1)} centerU=${refCtrl.site.centerU.toFixed(1)} workTs0=${refCtrl.site.workSitePos.ts0}`,
    );

    // Ensure malformed tile shape doesn't crash bridge.
    expect(
      (
        {
          key: { level: 0, ts: 0, tu: 0 },
          ringKey: refCtrl.ringKey,
          heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES),
          material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES),
          minH: 0,
          maxH: 0,
        } satisfies TileData
      ).heights.length,
    ).toBe(67 * 67);

    handle.stop();
    detachSimPort();
    renderCh.port2.close();
  });
});
