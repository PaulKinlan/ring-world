// Lazy Render Worker MessagePort bridge for `?flags=pump-basin` (#5988).
// Auto-discovered by `apps/web/src/workers/render-bridges-lazy.ts` via `__arcwardPumpBasinPort`.
import {
  type RenderPass,
  type RingKey,
  type RingSpec,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type WorkerScope,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import { PUMP_BASIN_MAX_ACTIVE_TILES } from '@arcward/sim';
import { isPumpBasinRenderPortMessage, type PumpBasinRenderPortPayload } from './types.ts';

interface TerrainPreloadTaker extends RenderPass {
  preloadTile(data: TileData): boolean;
}

interface WaterTileUpsertTaker extends RenderPass {
  upsertTile(tile: TileData): boolean;
  removeTile?(key: TileData['key']): boolean;
}

function takesTerrainPreload(pass: RenderPass | undefined): pass is TerrainPreloadTaker {
  return Boolean(
    pass &&
      pass.name === 'terrain' &&
      typeof (pass as Partial<TerrainPreloadTaker>).preloadTile === 'function',
  );
}

function takesWaterUpsert(pass: RenderPass | undefined): pass is WaterTileUpsertTaker {
  return Boolean(
    pass &&
      pass.name === 'water' &&
      typeof (pass as Partial<WaterTileUpsertTaker>).upsertTile === 'function',
  );
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object') return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function isValidTilePayload(raw: unknown): raw is TileData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const t = raw as Partial<TileData>;
  if (
    !t.key ||
    typeof t.key.level !== 'number' ||
    typeof t.key.ts !== 'number' ||
    typeof t.key.tu !== 'number' ||
    typeof t.ringKey !== 'string' ||
    !(t.heights instanceof Float32Array) ||
    t.heights.length !== TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES ||
    !(t.material instanceof Uint8Array) ||
    t.material.length !== TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES
  ) {
    return false;
  }
  return true;
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Isolate telemetry errors inside worker bridge.
  }
}

export function attachPumpBasinRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks?: RenderWorkerHooks,
): RenderWorkerHooks {
  const safeHooks: RenderWorkerHooks = baseHooks ?? {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let cachedRingKey: RingKey | null = null;
  const cachedTiles = new Map<string, TileData>();
  let terrainTakers: TerrainPreloadTaker[] = [];
  let waterTakers: WaterTileUpsertTaker[] = [];

  const applyTiles = (tiles: Iterable<TileData>): void => {
    for (const tile of tiles) {
      for (const terrain of terrainTakers) {
        try {
          terrain.preloadTile(tile);
        } catch (err) {
          safeObsError(err, { kind: 'render.pump-basin.terrain' });
        }
      }
      for (const water of waterTakers) {
        try {
          water.upsertTile(tile);
        } catch (err) {
          safeObsError(err, { kind: 'render.pump-basin.water' });
        }
      }
    }
  };

  const clearCachedFromWater = (): void => {
    for (const tile of cachedTiles.values()) {
      for (const water of waterTakers) {
        try {
          water.removeTile?.(tile.key);
        } catch {
          // Ignore optional removeTile cleanup failure.
        }
      }
    }
    cachedTiles.clear();
  };

  const onPortMessage = (ev: MessageEvent<unknown>): void => {
    const data = ev?.data as Partial<PumpBasinRenderPortPayload> | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'clear') {
      if (data.ringKey === undefined || data.ringKey === activeRingKey) {
        clearCachedFromWater();
      }
      return;
    }
    if (data.type === 'syncTiles') {
      const rk = typeof data.ringKey === 'string' ? data.ringKey : '';
      if (!rk || (activeRingKey !== null && rk !== activeRingKey)) return;
      if (cachedRingKey !== rk) {
        clearCachedFromWater();
        cachedRingKey = rk;
      }
      const list = Array.isArray(data.tiles) ? data.tiles : [];
      const limit = Math.min(list.length, PUMP_BASIN_MAX_ACTIVE_TILES);
      const valid: TileData[] = [];
      for (let i = 0; i < limit; i++) {
        const t = list[i];
        if (!isValidTilePayload(t) || t.ringKey !== rk) continue;
        const kStr = `${t.key.level}:${t.key.ts}:${t.key.tu}`;
        cachedTiles.set(kStr, t);
        valid.push(t);
      }
      if (valid.length > 0) applyTiles(valid);
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
        activePort.close();
      } catch {
        // Ignore stale port cleanup errors.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore closed/stubbed ports.
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (!isPumpBasinRenderPortMessage(ev?.data)) return;
      bindPort(ev.data.port);
    });
  } catch {
    // Isolate registration errors cleanly.
  }

  return {
    onInit(init) {
      safeHooks.onInit?.(init);
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      if (activeRingKey !== null && nextKey !== activeRingKey) {
        clearCachedFromWater();
        cachedRingKey = nextKey;
      }
      activeRingKey = nextKey;
      safeHooks.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      const nextKey = safeRingKey(ring);
      activeRingKey = nextKey;
      if (cachedRingKey !== null && cachedRingKey !== nextKey) {
        cachedTiles.clear();
      }
      terrainTakers = Array.isArray(passes) ? passes.filter(takesTerrainPreload) : [];
      waterTakers = Array.isArray(passes) ? passes.filter(takesWaterUpsert) : [];
      if (cachedRingKey === nextKey && cachedTiles.size > 0) {
        applyTiles(cachedTiles.values());
      }
      safeHooks.onPasses?.(passes, ring);
    },
  };
}
