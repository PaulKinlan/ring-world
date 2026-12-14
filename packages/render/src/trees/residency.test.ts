// CPU unit tests for level-2 plant tile selection, nearest-first streaming order, LRU eviction,
// uploadBytesPerFrame throttling, and 16-byte instance packing.
import {
  type GenJob,
  type GenResult,
  type ObsPortMessage,
  type ObsRecord,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  type RingKey,
  type RingSpec,
  TILE_BASE_M,
  type TileKey,
  tileEdgeM,
  tilesAround,
  tilesMetric,
} from '@arcward/core';
import { flushAll, initObs, stopObs } from '@arcward/obs';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import {
  createPlantSelectScratch,
  isPlantSpanStrictlyInOneillLand,
  isPlantSpanStrictlyInOneillWindow,
  isTreePosInOneillWindow,
  PACKED_TREE_INSTANCE_BYTES,
  PACKED_TREE_INSTANCE_U32S,
  PlantResidency,
  PlantTilePool,
  packPlantTile,
  selectPlantTilesInto,
  treeOneillBandPairCount,
  unpackPlantInstance,
} from './residency.ts';

function makePlantTile(
  ringKey: RingKey,
  ts: number,
  tu: number,
  count: number,
  species = 0,
  variant = 0,
): PlantTile {
  const instances = new Float32Array(count * PLANT_INSTANCE_FLOATS);
  for (let i = 0; i < count; i++) {
    const o = i * PLANT_INSTANCE_FLOATS;
    instances[o + PLANT_FIELD.ds] = (i * 13.5) % 256;
    instances[o + PLANT_FIELD.du] = (i * 29.25) % 256;
    instances[o + PLANT_FIELD.h] = 42.5 + (i % 7);
    instances[o + PLANT_FIELD.yaw] = (i * 0.7) % (Math.PI * 2);
    instances[o + PLANT_FIELD.scale] = 0.8 + (i % 5) * 0.1;
    instances[o + PLANT_FIELD.species] = species;
    instances[o + PLANT_FIELD.variant] = variant;
    instances[o + PLANT_FIELD.tint] = (i % 11) / 10;
  }
  return {
    key: { level: PLANT_TILE_LEVEL, ts, tu },
    ringKey,
    count,
    instances,
  };
}

class DeferredJobClient implements TileJobClient {
  nextId = 1;
  readonly submitted: {
    id: number;
    job: GenJob;
    priority: number;
    cancelled: boolean;
    resolve: (res: GenResult) => void;
    reject: (err: unknown) => void;
  }[] = [];

  submit(job: GenJob, priority: number): { id: number; result: Promise<GenResult> } {
    const id = this.nextId++;
    let resolve!: (res: GenResult) => void;
    let reject!: (err: unknown) => void;
    const result = new Promise<GenResult>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.submitted.push({ id, job, priority, cancelled: false, resolve, reject });
    return { id, result };
  }

  reprioritise(id: number, priority: number): void {
    const entry = this.submitted.find((s) => s.id === id);
    if (entry) entry.priority = priority;
  }

  cancel(id: number): void {
    const entry = this.submitted.find((s) => s.id === id);
    if (entry) entry.cancelled = true;
  }
}

describe('selectPlantTilesInto', () => {
  const ring: RingSpec = { ...debugRing(2 * Math.PI * 5e6), ringClass: 'small', widthM: 1024 };

  it('selects level-2 tiles within maxDistM sorted strictly nearest-first without duplicates', () => {
    const scratch = createPlantSelectScratch();
    const count = selectPlantTilesInto(
      {
        ring,
        cam: { ts0: 0, s: 12, u: 10, h: 5 },
        maxDistM: 600,
        yaw: 0,
        pitch: 0,
        fovRad: 1.2,
        aspect: 16 / 9,
        frustumCull: false,
      },
      scratch,
    );
    expect(count).toBeGreaterThan(0);
    const seen = new Set<string>();
    const edge = tileEdgeM(PLANT_TILE_LEVEL);
    const halfW = ring.widthM * 0.5;
    for (let i = 0; i < count; i++) {
      const t = scratch.tiles[i];
      if (!t) throw new Error(`missing tile ${i}`);
      expect(t.key.level).toBe(PLANT_TILE_LEVEL);
      expect(t.minDistM).toBeLessThanOrEqual(600);
      expect(t.maxDistM).toBeGreaterThanOrEqual(t.minDistM);
      expect((t.key.tu + 1) * edge).toBeGreaterThan(-halfW);
      expect(t.key.tu * edge).toBeLessThan(halfW);
      const prev = i > 0 ? scratch.tiles[i - 1] : undefined;
      if (prev) expect(t.minDistM).toBeGreaterThanOrEqual(prev.minDistM);
      const id = `${t.key.ts}/${t.key.tu}`;
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
    // Wrapped neighbor tile just west of ts = 0 must be included.
    const nAround = tilesAround(PLANT_TILE_LEVEL, ring.circumferenceM);
    expect(seen.has(`${nAround - 1}/0`)).toBe(true);
  });

  it('maintains precision halfway around a great ring (9.6e11 m)', () => {
    const great: RingSpec = { ...debugRing(9.6e11), ringClass: 'great', widthM: 1_000_000 };
    const halfTs0 = Math.floor(great.circumferenceM / TILE_BASE_M / 2);
    const scratch = createPlantSelectScratch();
    const n = selectPlantTilesInto(
      {
        ring: great,
        cam: { ts0: halfTs0, s: 8, u: 4, h: 2 },
        maxDistM: 300,
        yaw: 0,
        pitch: 0,
        fovRad: 1.2,
        aspect: 16 / 9,
        frustumCull: false,
      },
      scratch,
    );
    expect(n).toBeGreaterThan(0);
    expect(scratch.tiles[0]?.minDistM).toBe(0);
    expect(
      Math.abs(scratch.tiles[0]?.originCamRelS ?? Number.POSITIVE_INFINITY),
    ).toBeLessThanOrEqual(256);
  });
});

describe('PlantTilePool LRU eviction', () => {
  it('evicts the least recently used slot not pinned to the current frame', () => {
    const pool = new PlantTilePool(2);
    const k0: TileKey = { level: 2, ts: 0, tu: 0 };
    const k1: TileKey = { level: 2, ts: 1, tu: 0 };
    const k2: TileKey = { level: 2, ts: 2, tu: 0 };

    const s0 = pool.allocate(k0, 'r1', 10, 0, 10, 1, 0, 1);
    const s1 = pool.allocate(k1, 'r1', 20, 0, 10, 1, 0, 2);
    expect(s0?.slot).toBe(0);
    expect(s1?.slot).toBe(1);
    // Touch k0 at frame 3 so k1 becomes the LRU victim.
    pool.touch(k0, 'r1', 3);
    const s2 = pool.allocate(k2, 'r1', 30, 0, 10, 1, 0, 3);
    expect(s2?.slot).toBe(1);
    expect(pool.evictions).toBe(1);
    expect(pool.get(k0, 'r1')).not.toBeNull();
    expect(pool.get(k1, 'r1')).toBeNull();
    expect(pool.get(k2, 'r1')).not.toBeNull();

    // When every slot is pinned to frame 3, allocate refuses to overwrite an active slot.
    expect(pool.allocate(k1, 'r1', 5, 0, 10, 1, 0, 3)).toBeNull();
  });
});

describe('PlantResidency streaming order and upload budget', () => {
  const ring: RingSpec = { ...debugRing(), ringClass: 'orbital', widthM: 100_000 };

  it('requests nearest level-2 tiles first and respects uploadBytesPerFrame', async () => {
    const pool = new DeferredJobClient();
    const residency = new PlantResidency(pool, { capacity: 16, maxOutstanding: 8 });
    const scratch = createPlantSelectScratch();
    const count = selectPlantTilesInto(
      {
        ring,
        cam: { ts0: 2, s: 0, u: 128, h: 2 },
        maxDistM: 320,
        yaw: 0,
        pitch: 0,
        fovRad: 1.2,
        aspect: 16 / 9,
        frustumCull: false,
      },
      scratch,
    );

    const uploaded: string[] = [];
    residency.update(scratch.tiles, count, 'ring-a', 1, 0, 1024, (slot, tile) => {
      uploaded.push(`${slot}:${tile.key.ts}/${tile.key.tu}`);
    });

    expect(pool.submitted.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < pool.submitted.length; i++) {
      const cur = pool.submitted[i];
      const prev = pool.submitted[i - 1];
      if (!cur || !prev) throw new Error('missing submitted job');
      expect(cur.priority).toBeGreaterThanOrEqual(prev.priority);
      expect(cur.job.kind).toBe('genPlants');
    }

    // Complete all submitted jobs with 64 trees each (64 * 16 = 1024 bytes per tile).
    for (const req of pool.submitted) {
      if (req.job.kind === 'genPlants') {
        req.resolve({
          kind: 'plants',
          data: makePlantTile('ring-a', req.job.key.ts, req.job.key.tu, 64),
        });
      }
    }
    await Promise.resolve();
    await Promise.resolve();

    // Budget allows exactly 1 tile (1024 bytes) per frame.
    const tileBytes = 64 * PACKED_TREE_INSTANCE_BYTES;
    residency.update(scratch.tiles, count, 'ring-a', 2, 16, tileBytes, (slot, tile) => {
      uploaded.push(`${slot}:${tile.key.ts}/${tile.key.tu}`);
    });
    expect(uploaded.length).toBe(1);

    residency.update(scratch.tiles, count, 'ring-a', 3, 32, tileBytes * 2, (slot, tile) => {
      uploaded.push(`${slot}:${tile.key.ts}/${tile.key.tu}`);
    });
    expect(uploaded.length).toBe(3);

    // Switching ring clears resident slots and cancels nothing crashed.
    residency.reset();
    expect(residency.pool.size).toBe(0);
  });

  it('packs and unpacks PlantTile instances within expected quantization error', () => {
    const tile = makePlantTile('ring-a', 0, 0, 4, 3, 2);
    const out = new Uint32Array(4 * PACKED_TREE_INSTANCE_U32S);
    const meta = packPlantTile(tile, out, (sp, v) => sp * 4 + v);
    expect(meta.count).toBe(4);
    expect(meta.minH).toBeCloseTo(42.5, 4);
    expect(meta.maxH).toBeCloseTo(45.5, 4);
    const u = unpackPlantInstance(out, 2);
    expect(u.ds).toBeCloseTo(27.0, 2);
    expect(u.du).toBeCloseTo(58.5, 2);
    expect(u.h).toBeCloseTo(44.5, 5);
    expect(u.yaw).toBeCloseTo(1.4, 3);
    expect(u.scale).toBeCloseTo(1.0, 3);
    expect(u.variantSlot).toBe(14);
    expect(u.tint).toBeCloseTo(0.2, 2);
    expect(u.rankNorm).toBeCloseTo(2 / 4, 2);
  });

  it('skips non-finite plant instances and guards non-finite selectPlantTilesInto and pool capacities', () => {
    const tile = makePlantTile('ring-a', 0, 0, 3, 1, 0);
    // Corrupt instance 0 with NaN height and instance 1 with non-positive scale.
    tile.instances[0 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.h] = Number.NaN;
    tile.instances[1 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.scale] = 0;
    tile.instances[2 * PLANT_INSTANCE_FLOATS + PLANT_FIELD.tint] = Number.NaN;
    const out = new Uint32Array(3 * PACKED_TREE_INSTANCE_U32S);
    const meta = packPlantTile(tile, out, () => 0);
    expect(meta.count).toBe(1);
    expect(Number.isFinite(meta.minH)).toBe(true);
    expect(Number.isFinite(meta.maxH)).toBe(true);
    const unpacked = unpackPlantInstance(out, 0);
    expect(Number.isFinite(unpacked.h)).toBe(true);
    expect(unpacked.tint).toBe(0);

    const scratch = createPlantSelectScratch();
    expect(
      selectPlantTilesInto(
        {
          ring,
          cam: { ts0: 0, s: 0, u: 0, h: 0 },
          maxDistM: Number.POSITIVE_INFINITY,
          yaw: 0,
          pitch: 0,
          fovRad: 1.2,
          aspect: 16 / 9,
        },
        scratch,
      ),
    ).toBe(0);
    expect(
      selectPlantTilesInto(
        {
          ring,
          cam: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
          maxDistM: 500,
          yaw: 0,
          pitch: 0,
          fovRad: 1.2,
          aspect: 16 / 9,
        },
        scratch,
      ),
    ).toBe(0);

    const safePool = new PlantTilePool(Number.NaN);
    expect(safePool.capacity).toBe(1);
  });

  it('reports instantaneous tree resident/queued gauges across multiple frames without summing (#575)', async () => {
    const channel = new MessageChannel();
    const records: ObsRecord[] = [];
    const drained = new Promise<void>((resolve) => {
      channel.port2.onmessage = (ev: MessageEvent<ObsPortMessage | { __drain: true }>) => {
        if ('__drain' in ev.data) {
          resolve();
          return;
        }
        records.push(...ev.data.records);
      };
    });
    initObs({ thread: 'render', port: channel.port1, dev: false });
    try {
      const pool = new DeferredJobClient();
      const residency = new PlantResidency(pool, { capacity: 16, maxOutstanding: 8 });
      const scratch = createPlantSelectScratch();
      const count = selectPlantTilesInto(
        {
          ring,
          cam: { ts0: 2, s: 0, u: 128, h: 2 },
          maxDistM: 320,
          yaw: 0,
          pitch: 0,
          fovRad: 1.2,
          aspect: 16 / 9,
          frustumCull: false,
        },
        scratch,
      );
      for (let f = 1; f <= 5; f++) {
        residency.update(scratch.tiles, count, 'ring-gauge', f, f * 16, 1024, () => {});
      }
      const queuedAfter = residency.stats.inFlight;
      flushAll();
      channel.port1.postMessage({ __drain: true });
      await drained;

      const byName = new Map(
        records
          .filter((r): r is Extract<ObsRecord, { k: 'count' }> => r.k === 'count')
          .map((r) => [r.n, r.v]),
      );
      expect(byName.get(tilesMetric('trees.resident'))).toBe(0);
      expect(byName.get(tilesMetric('trees.queued'))).toBe(queuedAfter);
    } finally {
      stopObs();
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('does not pin behind-camera distant tiles so extended flying wedges can evict old slots cleanly', async () => {
    const pool = new DeferredJobClient();
    const residency = new PlantResidency(pool, { capacity: 2, maxOutstanding: 8 });

    // Preload two distant tiles at frame 1 (both behind the camera at frame 2).
    residency.preload(
      makePlantTile('ring-fly', 0, 0, 16),
      { count: 16, minH: 0, maxH: 10, variantMaskLo: 1, variantMaskHi: 0 },
      1,
    );
    residency.preload(
      makePlantTile('ring-fly', 1, 0, 16),
      { count: 16, minH: 0, maxH: 10, variantMaskLo: 1, variantMaskHi: 0 },
      1,
    );
    expect(residency.pool.size).toBe(2);

    // Frame 2: both resident tiles are behind camera (`inView: false`) while a new forward tile
    // (`inView: true`) streams in. Behind-camera slots must remain evictable instead of deadlocking.
    const selected = [
      {
        key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
        keyStr: '2/0/0',
        originCamRelS: -1200,
        originCamRelU: 0,
        minDistM: 1200,
        maxDistM: 1456,
        inView: false,
      },
      {
        key: { level: PLANT_TILE_LEVEL, ts: 1, tu: 0 },
        keyStr: '2/1/0',
        originCamRelS: -944,
        originCamRelU: 0,
        minDistM: 944,
        maxDistM: 1200,
        inView: false,
      },
      {
        key: { level: PLANT_TILE_LEVEL, ts: 16, tu: 0 },
        keyStr: '2/16/0',
        originCamRelS: 3840,
        originCamRelU: 0,
        minDistM: 3840,
        maxDistM: 4096,
        inView: true,
      },
    ];

    residency.update(selected, selected.length, 'ring-fly', 2, 16, 1024 * 1024, () => undefined);
    expect(pool.submitted).toHaveLength(1);
    const req = pool.submitted[0];
    if (!req) throw new Error('expected forward tile request');
    req.resolve({ kind: 'plants', data: makePlantTile('ring-fly', 16, 0, 16) });
    await Promise.resolve();
    await Promise.resolve();

    const draws = residency.update(
      selected,
      selected.length,
      'ring-fly',
      3,
      32,
      1024 * 1024,
      () => ({ count: 16, minH: 0, maxH: 10, variantMaskLo: 1, variantMaskHi: 0 }),
    );
    expect(draws).toHaveLength(1);
    expect(draws[0]?.selected.keyStr).toBe('2/16/0');
    expect(draws[0]?.slot.uploadedAtMs).toBe(32);
    expect(residency.pool.evictions).toBe(1);
  });

  it('excludes O’Neill Option B window strips in selectPlantTilesInto and packPlantTile while keeping land & Option A intact', () => {
    const bandedRing: RingSpec = {
      ...debugRing(),
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480, // 80 level-2 (256 m) tiles; 3 pairs -> 3,413.33 m per 60 deg strip
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const optionARing: RingSpec = {
      ...bandedRing,
      bands: 1,
      generator: 'oneill-habitat-v1',
    };
    const C = bandedRing.circumferenceM;

    // Pure span predicates: Strip 0 Land [0, 3413.33), Strip 1 Window [3413.33, 6826.67).
    expect(isPlantSpanStrictlyInOneillWindow(4_096, 4_352, C, 0)).toBe(false);
    expect(isPlantSpanStrictlyInOneillLand(4_096, 4_352, C, 0)).toBe(true);
    expect(isPlantSpanStrictlyInOneillWindow(1_024, 1_280, C, 3)).toBe(false);
    expect(isPlantSpanStrictlyInOneillLand(1_024, 1_280, C, 3)).toBe(true);
    expect(isPlantSpanStrictlyInOneillWindow(4_096, 4_352, C, 3)).toBe(true);
    expect(isPlantSpanStrictlyInOneillLand(4_096, 4_352, C, 3)).toBe(false);
    // Tile ts = 13 covers [3328, 3584) straddling p = 0.5 at 3413.33 m -> neither pure window nor pure land.
    expect(isPlantSpanStrictlyInOneillWindow(13 * 256, 14 * 256, C, 3)).toBe(false);
    expect(isPlantSpanStrictlyInOneillLand(13 * 256, 14 * 256, C, 3)).toBe(false);

    // Tile selection around the p = 0.5 boundary (s = 3,413.33 m, ts0 = 53, s = 21.33 m):
    const scratch = createPlantSelectScratch();
    const bandedCount = selectPlantTilesInto(
      {
        ring: bandedRing,
        cam: { ts0: 53, s: 21.3333, u: 0, h: 12 },
        maxDistM: 1_500,
        yaw: 0,
        pitch: 0,
        fovRad: 1.2,
        aspect: 16 / 9,
        frustumCull: false,
      },
      scratch,
    );
    expect(bandedCount).toBeGreaterThan(0);
    let sawBoundaryTile = false;
    for (let i = 0; i < bandedCount; i++) {
      const sel = scratch.tiles[i];
      if (!sel) continue;
      const s0 = sel.key.ts * 256;
      expect(isPlantSpanStrictlyInOneillWindow(s0, s0 + 256, C, 3)).toBe(false);
      if (sel.key.ts === 13 && sel.key.tu === 0) sawBoundaryTile = true;
    }
    expect(sawBoundaryTile).toBe(true);

    // Option A selects strictly more tiles (including the window-zone tiles ts = 14..18).
    const optACount = selectPlantTilesInto(
      {
        ring: optionARing,
        cam: { ts0: 53, s: 21.3333, u: 0, h: 12 },
        maxDistM: 1_500,
        yaw: 0,
        pitch: 0,
        fovRad: 1.2,
        aspect: 16 / 9,
        frustumCull: false,
      },
      scratch,
    );
    expect(optACount).toBeGreaterThan(bandedCount);

    // packPlantTile on boundary-straddling tile ts = 13 [3328, 3584) with 2 land trees + 2 window trees:
    const instances = new Float32Array(4 * PLANT_INSTANCE_FLOATS);
    const setTree = (idx: number, ds: number) => {
      const o = idx * PLANT_INSTANCE_FLOATS;
      instances[o + PLANT_FIELD.ds] = ds;
      instances[o + PLANT_FIELD.du] = 64;
      instances[o + PLANT_FIELD.h] = 10;
      instances[o + PLANT_FIELD.yaw] = 0.5;
      instances[o + PLANT_FIELD.scale] = 1.2;
      instances[o + PLANT_FIELD.species] = 0;
      instances[o + PLANT_FIELD.variant] = 0;
      instances[o + PLANT_FIELD.tint] = 0.5;
    };
    setTree(0, 20); // worldS = 3348 < 3413.33 -> Land (keep)
    setTree(1, 70); // worldS = 3398 < 3413.33 -> Land (keep)
    setTree(2, 120); // worldS = 3448 >= 3413.33 -> Window (drop)
    setTree(3, 220); // worldS = 3548 >= 3413.33 -> Window (drop)
    const straddleTile: PlantTile = {
      ringKey: 'w:banded',
      key: { level: PLANT_TILE_LEVEL, ts: 13, tu: 0 },
      count: 4,
      instances,
    };
    const out = new Uint32Array(16 * PACKED_TREE_INSTANCE_U32S);
    const slotOf = () => 0;
    const unfiltered = packPlantTile(straddleTile, out, slotOf, null);
    expect(unfiltered.count).toBe(4);
    const filtered = packPlantTile(straddleTile, out, slotOf, { circumferenceM: C, bandPairs: 3 });
    expect(filtered.count).toBe(2);
    expect(unpackPlantInstance(out, 0).ds).toBeCloseTo(20, 1);
    expect(unpackPlantInstance(out, 1).ds).toBeCloseTo(70, 1);

    // Pure window tile ts = 16 [4096, 4352) packs to 0 instances in O(1).
    const windowTile: PlantTile = {
      ringKey: 'w:banded',
      key: { level: PLANT_TILE_LEVEL, ts: 16, tu: 0 },
      count: 4,
      instances,
    };
    expect(packPlantTile(windowTile, out, slotOf, { circumferenceM: C, bandPairs: 3 }).count).toBe(
      0,
    );

    // Defaulted oneill-banded-v1 (ends: 'caps', omitted bands) resolves to 3 pairs (3L+3W),
    // excludes glass-bay tiles in selectPlantTilesInto, and wraps multi-tile RingPos cleanly.
    const defaultedBandedRing: RingSpec = {
      ...debugRing(),
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      ends: 'caps',
      generator: 'oneill-banded-v1',
    };
    expect(treeOneillBandPairCount(debugRing())).toBe(0);
    expect(treeOneillBandPairCount(optionARing)).toBe(0);
    expect(treeOneillBandPairCount(bandedRing)).toBe(3);
    expect(treeOneillBandPairCount({ ...bandedRing, bands: 3 })).toBe(3);
    expect(treeOneillBandPairCount(defaultedBandedRing)).toBe(3);

    // Multi-tile wrap-safe predicate: s = 1024 m (Land -> false), s = 4096 m (Window -> true),
    // wrapped across +1 full circumference (ts0 = 20480/64 + 64 = 384 -> Window -> true).
    expect(isTreePosInOneillWindow(defaultedBandedRing, { ts0: 16, s: 0 })).toBe(false);
    expect(isTreePosInOneillWindow(defaultedBandedRing, { ts0: 64, s: 0 })).toBe(true);
    expect(isTreePosInOneillWindow(defaultedBandedRing, { ts0: 384, s: 0 })).toBe(true);
    expect(isTreePosInOneillWindow(optionARing, { ts0: 64, s: 0 })).toBe(false);

    const defaultedCount = selectPlantTilesInto(
      {
        ring: defaultedBandedRing,
        cam: { ts0: 53, s: 21.3333, u: 0, h: 12 },
        maxDistM: 1_500,
        yaw: 0,
        pitch: 0,
        fovRad: 1.2,
        aspect: 1.6,
        frustumCull: false,
      },
      scratch,
    );
    expect(defaultedCount).toBe(bandedCount);
  });
});
