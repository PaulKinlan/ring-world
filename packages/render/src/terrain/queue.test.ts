import {
  type GenJob,
  type GenResult,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
  tileKeyString,
} from '@arcward/core';
import { CancelledError } from '@arcward/transport';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { TILE_UPLOAD_BYTES, TileLayerPool } from './cache.ts';
import { type SelectedTile, selectTiles } from './select.ts';
import {
  type TileJobClient,
  TileStreamer,
  tileRequestPriority,
  tileRequestScore,
  viewDotWeight,
} from './stream.ts';

interface MockEntry {
  id: number;
  job: GenJob;
  priority: number;
  cancelled: boolean;
  resolve(r: GenResult): void;
  reject(e: unknown): void;
}

class MockJobPool implements TileJobClient {
  nextId = 1;
  readonly entries = new Map<number, MockEntry>();
  readonly submitted: MockEntry[] = [];
  readonly cancelledIds: number[] = [];

  submit(job: GenJob, priority: number): { id: number; result: Promise<GenResult> } {
    const id = this.nextId++;
    let resolve!: (r: GenResult) => void;
    let reject!: (e: unknown) => void;
    const result = new Promise<GenResult>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    result.catch(() => {});
    const entry: MockEntry = { id, job, priority, cancelled: false, resolve, reject };
    this.entries.set(id, entry);
    this.submitted.push(entry);
    return { id, result };
  }

  reprioritise(id: number, priority: number): void {
    const e = this.entries.get(id);
    if (e) e.priority = priority;
  }

  cancel(id: number): void {
    const e = this.entries.get(id);
    if (!e || e.cancelled) return;
    e.cancelled = true;
    this.cancelledIds.push(id);
    this.entries.delete(id);
    e.reject(new CancelledError(`cancelled ${id}`));
  }

  completeTile(id: number, h = 5): void {
    const e = this.entries.get(id);
    if (e?.job.kind !== 'genTile') return;
    this.entries.delete(id);
    const data: TileData = {
      key: e.job.key,
      ringKey: e.job.ringKey,
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(h),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
      minH: h,
      maxH: h,
    };
    e.resolve({ kind: 'tile', data });
  }
}

function sel(key: TileKey, distanceM: number, screenPx: number, viewDot = 1): SelectedTile {
  return {
    key,
    morph: 0,
    morphStart: 100,
    morphEnd: 200,
    distanceM,
    screenPx,
    viewDot,
  };
}

function makeTileData(key: TileKey, ringKey = 'ring-q', h = 10): TileData {
  return {
    key,
    ringKey,
    heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(h),
    material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
    minH: h,
    maxH: h,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('terrain camera-priority queue & look-ahead (#212)', () => {
  it('ranks tiles monotonically by (screenPx * viewDotWeight) / max(1, distM) and keeps fallbacks urgent', () => {
    expect(viewDotWeight(1)).toBeCloseTo(1, 6);
    expect(viewDotWeight(0)).toBeCloseTo(0.35, 6);
    expect(viewDotWeight(-1)).toBeCloseTo(0.05, 6);

    // Center-of-view beats peripheral edge and behind-camera at identical distance & screenPx.
    const center = tileRequestPriority(200, 300, 1);
    const edge = tileRequestPriority(200, 300, 0);
    const behind = tileRequestPriority(200, 300, -1);
    expect(center).toBeLessThan(edge);
    expect(edge).toBeLessThan(behind);

    expect(tileRequestScore(200, 300, 1)).toBeGreaterThan(tileRequestScore(200, 300, 0));
    expect(tileRequestScore(200, 300, 0)).toBeGreaterThan(tileRequestScore(200, 300, -1));

    // Even ultra-close giant screenPx tiles stay strictly behind fallback parents (-10_000 band).
    const ultraClosePrio = tileRequestPriority(1, 500_000, 1);
    expect(ultraClosePrio).toBeGreaterThan(-1_000);
  });

  it('selectTilesInto populates viewDot favoring ahead tiles over side peripheral tiles', () => {
    const ring = debugRing();
    const tiles = selectTiles({
      ring,
      cam: { ts0: 200, s: 10, u: 0, h: 120 },
      yaw: 0,
      pitch: -0.2,
      fovRad: 1.4,
      aspect: 16 / 9,
      viewportHeight: 1080,
      quality: 'low',
      refH: 0,
      frustumCull: true,
    });
    expect(tiles.length).toBeGreaterThan(2);
    for (const t of tiles) {
      expect(t.viewDot).toBeDefined();
      expect(t.viewDot as number).toBeGreaterThanOrEqual(-1);
      expect(t.viewDot as number).toBeLessThanOrEqual(1);
    }
    const maxDot = Math.max(...tiles.map((t) => t.viewDot ?? -1));
    const minDot = Math.min(...tiles.map((t) => t.viewDot ?? 1));
    expect(maxDot).toBeGreaterThan(0.8);
    expect(maxDot).toBeGreaterThan(minDot);
  });

  it('displaces lower-priority queued and prefetch jobs immediately on sudden camera turn', () => {
    const pool = new MockJobPool();
    const cache = new TileLayerPool(64);
    // Bound outstanding slots to 4 to exercise queue saturation + displacement cleanly.
    const streamer = new TileStreamer(pool, { maxOutstanding: 4 });
    const ring = debugRing();

    // Seed level-12 root so only leaves are submitted.
    cache.allocate(makeTileData({ level: 12, ts: 0, tu: 0 }), 1);

    const h1 = sel({ level: 0, ts: 10, tu: 0 }, 5000, 80, 0.2);
    const h2 = sel({ level: 0, ts: 11, tu: 0 }, 6000, 80, 0.2);
    const h3 = sel({ level: 0, ts: 12, tu: 0 }, 7000, 80, 0.2);
    const h4 = sel({ level: 0, ts: 13, tu: 0 }, 8000, 80, 0.2);

    streamer.update([h1, h2, h3, h4], cache, ring, 'ring-q', 2, 100, TILE_UPLOAD_BYTES * 8);
    expect(pool.entries.size).toBe(4);

    // Next frame: retain h1/h2 at far distance while turning straight onto urgent close leaf u1, u2.
    const u1 = sel({ level: 0, ts: 1, tu: 0 }, 30, 400, 1);
    const u2 = sel({ level: 0, ts: 2, tu: 0 }, 40, 350, 1);
    streamer.update([u1, u2, h1, h2], cache, ring, 'ring-q', 3, 116, TILE_UPLOAD_BYTES * 8);

    // h3 & h4 left selection and were cancelled; u1 & u2 took their priority slots.
    const activeKeys = [...pool.entries.values()]
      .filter((e) => e.job.kind === 'genTile')
      .map((e) => tileKeyString((e.job as Extract<GenJob, { kind: 'genTile' }>).key));
    expect(activeKeys).toContain('0/1/0');
    expect(activeKeys).toContain('0/2/0');
    expect(pool.cancelledIds.length).toBeGreaterThanOrEqual(2);
  });

  it('drops stale completed tiles before upload without consuming UploadBudget', async () => {
    const pool = new MockJobPool();
    const cache = new TileLayerPool(16);
    const streamer = new TileStreamer(pool);
    const ring = debugRing();

    cache.allocate(makeTileData({ level: 12, ts: 0, tu: 0 }), 1);

    const a = sel({ level: 0, ts: 0, tu: 0 }, 40, 300, 1);
    const b = sel({ level: 0, ts: 1, tu: 0 }, 80, 200, 1);
    streamer.update([a, b], cache, ring, 'ring-q', 2, 100, TILE_UPLOAD_BYTES * 4);

    const jobA = pool.submitted.find(
      (e) => e.job.kind === 'genTile' && tileKeyString(e.job.key) === '0/0/0',
    );
    const jobB = pool.submitted.find(
      (e) => e.job.kind === 'genTile' && tileKeyString(e.job.key) === '0/1/0',
    );
    expect(jobA).toBeDefined();
    expect(jobB).toBeDefined();

    // Both complete before next frame, then tile B leaves selection -> B must drop pre-upload.
    pool.completeTile(jobA?.id as number, 12);
    pool.completeTile(jobB?.id as number, 18);
    await flushMicrotasks();

    const uploadedKeys: string[] = [];
    streamer.update([a], cache, ring, 'ring-q', 3, 115, TILE_UPLOAD_BYTES * 4, (_layer, data) =>
      uploadedKeys.push(tileKeyString(data.key)),
    );

    expect(uploadedKeys).toEqual(['0/0/0']);
    expect(streamer.stats.staleDropped).toBe(1);
    expect(streamer.stats.requestToVisibleP95Ms).toBeGreaterThanOrEqual(15);
  });

  it('pre-seeds 2-4 s look-ahead tiles behind visible priority and protects current-frame LRU slots', async () => {
    const pool = new MockJobPool();
    // Capacity = 6: 2 visible active leaves + 1 root leaves 3 slots for prefetch without eviction.
    const cache = new TileLayerPool(6);
    const streamer = new TileStreamer(pool);
    const ring = debugRing();

    cache.allocate(makeTileData({ level: 12, ts: 0, tu: 0 }), 1);

    const vis1 = sel({ level: 0, ts: 0, tu: 0 }, 50, 300, 1);
    const vis2 = sel({ level: 0, ts: 1, tu: 0 }, 90, 220, 0.9);
    const pf1 = sel({ level: 0, ts: 50, tu: 0 }, 200, 240, 1);
    const pf2 = sel({ level: 0, ts: 51, tu: 0 }, 260, 200, 1);

    streamer.update(
      [vis1, vis2],
      cache,
      ring,
      'ring-q',
      2,
      100,
      TILE_UPLOAD_BYTES * 8,
      undefined,
      2,
      [pf1, pf2],
      2,
    );

    const byKey = new Map(
      pool.submitted
        .filter(
          (e): e is MockEntry & { job: Extract<GenJob, { kind: 'genTile' }> } =>
            e.job.kind === 'genTile',
        )
        .map((e) => [tileKeyString(e.job.key), e]),
    );
    expect(byKey.get('0/0/0')).toBeDefined();
    expect(byKey.get('0/50/0')).toBeDefined();
    expect(streamer.stats.prefetchRequested).toBe(2);
    // Visible active tiles strictly outrank look-ahead prefetch jobs.
    expect(byKey.get('0/0/0')?.priority as number).toBeLessThan(
      byKey.get('0/50/0')?.priority as number,
    );

    // Complete everything: active visible tiles upload, prefetch tiles upload into spare slots.
    for (const entry of byKey.values()) {
      pool.completeTile(entry.id, 14);
    }
    await flushMicrotasks();

    streamer.update(
      [vis1, vis2],
      cache,
      ring,
      'ring-q',
      3,
      120,
      TILE_UPLOAD_BYTES * 8,
      undefined,
      2,
      [pf1, pf2],
      2,
    );
    // Wait: pf1/pf2 still sit behind vis1/vis2 when sorted by priority; activeRemaining reaches 0
    // before pf1 uploads, and cache capacity (6) > selectedCount (2), so pf1 & pf2 upload cleanly.
    expect(cache.get(pf1.key, 'ring-q')).not.toBeNull();
    // Current-frame visible draws remained resident and untouched by prefetch uploads.
    expect(cache.get(vis1.key, 'ring-q')).not.toBeNull();
    expect(cache.get(vis2.key, 'ring-q')).not.toBeNull();

    // Advance camera 3 s ahead directly onto pf1 & pf2: zero worker requests needed, zero missing!
    const requestsBeforeArrival = pool.submitted.length;
    const arrivalDraws = streamer.update(
      [sel(pf1.key, 30, 320, 1), sel(pf2.key, 60, 260, 1)],
      cache,
      ring,
      'ring-q',
      4,
      3100,
      TILE_UPLOAD_BYTES * 8,
    );
    expect(arrivalDraws.length).toBe(2);
    expect(streamer.stats.missingDraws).toBe(0);
    expect(streamer.stats.fallbackDraws).toBe(0);
    expect(streamer.stats.prefetchHits).toBe(2);
    expect(pool.submitted.length).toBe(requestsBeforeArrival);
  });

  it('skips prefetch upload under cache pressure so active visible tiles never get evicted', async () => {
    const pool = new MockJobPool();
    // Exact capacity = 2 matching 2 visible tiles: zero headroom for prefetch uploads.
    const cache = new TileLayerPool(2);
    const streamer = new TileStreamer(pool);
    const ring = debugRing();

    const vis1 = sel({ level: 0, ts: 0, tu: 0 }, 30, 300, 1);
    const vis2 = sel({ level: 0, ts: 1, tu: 0 }, 40, 260, 1);
    cache.allocate(makeTileData(vis1.key), 1);
    cache.allocate(makeTileData(vis2.key), 1);

    const pf = sel({ level: 0, ts: 40, tu: 0 }, 200, 220, 1);
    streamer.update(
      [vis1, vis2],
      cache,
      ring,
      'ring-q',
      2,
      100,
      TILE_UPLOAD_BYTES * 8,
      undefined,
      2,
      [pf],
      1,
    );

    const pfJob = pool.submitted.find(
      (e) => e.job.kind === 'genTile' && tileKeyString(e.job.key) === '0/40/0',
    );
    expect(pfJob).toBeDefined();
    pool.completeTile(pfJob?.id as number, 9);
    await flushMicrotasks();

    const uploadedKeys: string[] = [];
    streamer.update(
      [vis1, vis2],
      cache,
      ring,
      'ring-q',
      3,
      120,
      TILE_UPLOAD_BYTES * 8,
      (_layer, data) => uploadedKeys.push(tileKeyString(data.key)),
      2,
      [pf],
      1,
    );

    expect(uploadedKeys).toEqual([]);
    expect(cache.get(vis1.key, 'ring-q')).not.toBeNull();
    expect(cache.get(vis2.key, 'ring-q')).not.toBeNull();
    expect(cache.get(pf.key, 'ring-q')).toBeNull();
    expect(streamer.stats.staleDropped).toBeGreaterThanOrEqual(1);
  });

  it('keeps current-frame LRU slots locked when prefetch evicts only stale old slots', async () => {
    const pool = new MockJobPool();
    // Capacity = 3: 1 current-frame pinned leaf + 2 stale leaves from frame 1.
    const cache = new TileLayerPool(3);
    const streamer = new TileStreamer(pool);
    const ring = debugRing();

    const active = sel({ level: 0, ts: 0, tu: 0 }, 30, 300, 1);
    const oldA: TileKey = { level: 0, ts: 5, tu: 0 };
    const oldB: TileKey = { level: 0, ts: 6, tu: 0 };
    cache.allocate(makeTileData(active.key), 1);
    cache.allocate(makeTileData(oldA), 1);
    cache.allocate(makeTileData(oldB), 1);

    const pf = sel({ level: 0, ts: 30, tu: 0 }, 200, 220, 1);
    // Only 1 active tile (< capacity 3), so spare stale slots can absorb prefetch without touching frame 2 active slot.
    streamer.update([active], cache, ring, 'ring-q', 2, 100, TILE_UPLOAD_BYTES * 8, undefined, 1, [
      pf,
    ]);

    const pfJob = pool.submitted.find(
      (e) => e.job.kind === 'genTile' && tileKeyString(e.job.key) === '0/30/0',
    );
    expect(pfJob).toBeDefined();
    pool.completeTile(pfJob?.id as number, 11);
    await flushMicrotasks();

    streamer.update([active], cache, ring, 'ring-q', 3, 120, TILE_UPLOAD_BYTES * 8, undefined, 1, [
      pf,
    ]);
    expect(cache.get(active.key, 'ring-q')).not.toBeNull();
    expect(cache.get(pf.key, 'ring-q')).not.toBeNull();
  });
});
