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
import type { SelectedTile } from './select.ts';
import { type TileJobClient, type TileStore, TileStreamer } from './stream.ts';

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
  readonly reprioritised: { id: number; priority: number }[] = [];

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
    if (!e) return;
    e.priority = priority;
    this.reprioritised.push({ id, priority });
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

function sel(key: TileKey, distanceM: number, screenPx: number): SelectedTile {
  return {
    key,
    morph: 0,
    morphStart: 100,
    morphEnd: 200,
    distanceM,
    screenPx,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('terrain TileStreamer', () => {
  it('prioritizes coarse fallback roots first, then closer / larger-screen tiles', () => {
    const pool = new MockJobPool();
    const cache = new TileLayerPool(64);
    const streamer = new TileStreamer(pool);
    const ring = debugRing();

    const farSmall = sel({ level: 0, ts: 2, tu: 0 }, 200, 30);
    const nearLarge = sel({ level: 0, ts: 0, tu: 0 }, 40, 300);

    streamer.update([farSmall, nearLarge], cache, ring, 'ring-a', 1, 1000, TILE_UPLOAD_BYTES * 8);

    const byKey = new Map(
      pool.submitted
        .filter(
          (e): e is MockEntry & { job: Extract<GenJob, { kind: 'genTile' }> } =>
            e.job.kind === 'genTile',
        )
        .map((e) => [tileKeyString(e.job.key), e.priority]),
    );
    const rootPrio = byKey.get('12/0/0');
    const nearPrio = byKey.get('0/0/0');
    const farPrio = byKey.get('0/2/0');
    expect(rootPrio).toBeDefined();
    expect(nearPrio).toBeDefined();
    expect(farPrio).toBeDefined();
    // Lower priority number runs first in JobPool.
    expect(rootPrio as number).toBeLessThan(nearPrio as number);
    expect(nearPrio as number).toBeLessThan(farPrio as number);
  });

  it('cancels outstanding tile jobs when they leave the view', () => {
    const pool = new MockJobPool();
    const cache = new TileLayerPool(64);
    const streamer = new TileStreamer(pool);
    const ring = debugRing();

    const tA = sel({ level: 1, ts: 0, tu: 0 }, 80, 200);
    const tB = sel({ level: 1, ts: 1, tu: 0 }, 160, 120);
    streamer.update([tA, tB], cache, ring, 'ring-a', 1, 1000, TILE_UPLOAD_BYTES * 8);

    const jobB = pool.submitted.find(
      (e) => e.job.kind === 'genTile' && tileKeyString(e.job.key) === '1/1/0',
    );
    expect(jobB).toBeDefined();

    // Frame 2: tB has left the view.
    streamer.update([tA], cache, ring, 'ring-a', 2, 1016, TILE_UPLOAD_BYTES * 8);
    expect(pool.cancelledIds).toContain(jobB?.id);
  });

  it('falls back to the nearest resident ancestor with exact sub-tile UV bounds', async () => {
    const pool = new MockJobPool();
    const cache = new TileLayerPool(64);
    const streamer = new TileStreamer(pool);
    const ring = debugRing();

    // Seed level-2 ancestor (2/1/-1) directly into the cache.
    const ancestorKey: TileKey = { level: 2, ts: 1, tu: -1 };
    const ancestorSlot = cache.allocate(
      {
        key: ancestorKey,
        ringKey: 'ring-a',
        heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(15),
        material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
        minH: 15,
        maxH: 15,
      },
      1,
    );
    expect(ancestorSlot).not.toBeNull();

    // Level-0 descendant: ts = 1*4 + 3 = 7, tu = -1*4 + 1 = -3.
    const leaf = sel({ level: 0, ts: 7, tu: -3 }, 30, 250);
    const resolved = streamer.update([leaf], cache, ring, 'ring-a', 2, 1000, TILE_UPLOAD_BYTES * 4);
    expect(resolved.length).toBe(1);
    const draw = resolved[0];
    expect(draw?.residentLayer).toBe(ancestorSlot?.layer);
    expect(draw?.residentLevel).toBe(2);
    expect(draw?.uvScale).toBeCloseTo(0.25, 6);
    expect(draw?.uvOffsetS).toBeCloseTo(0.75, 6);
    expect(draw?.uvOffsetU).toBeCloseTo(0.25, 6);

    // Now complete the level-0 tile job and verify next frame switches to exact level 0.
    const leafJob = pool.submitted.find(
      (e) => e.job.kind === 'genTile' && tileKeyString(e.job.key) === '0/7/-3',
    );
    expect(leafJob).toBeDefined();
    pool.completeTile(leafJob?.id as number, 22);
    await flushMicrotasks();

    const uploaded: TileData[] = [];
    const resolved2 = streamer.update(
      [leaf],
      cache,
      ring,
      'ring-a',
      3,
      1020,
      TILE_UPLOAD_BYTES * 4,
      (_layer, data) => uploaded.push(data),
    );
    expect(uploaded.length).toBe(1);
    expect(resolved2.length).toBe(1);
    expect(resolved2[0]?.residentLevel).toBe(0);
    expect(resolved2[0]?.uvScale).toBe(1);
    expect(resolved2[0]?.uvOffsetS).toBe(0);
    expect(resolved2[0]?.uvOffsetU).toBe(0);
  });

  it('cancels stale jobs on ring change and supports an optional TileStore (OPFS seam)', async () => {
    const pool = new MockJobPool();
    const stored = new Map<string, TileData>();
    const store: TileStore = {
      async get(rk, k) {
        return stored.get(`${rk}:${tileKeyString(k)}`) ?? null;
      },
      put(rk, data) {
        stored.set(`${rk}:${tileKeyString(data.key)}`, data);
      },
    };
    const cache = new TileLayerPool(64);
    const streamer = new TileStreamer(pool, { store });
    const ring = debugRing();

    const key: TileKey = { level: 12, ts: 0, tu: 0 };
    const cachedTile: TileData = {
      key,
      ringKey: 'ring-cached',
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(42),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(3),
      minH: 42,
      maxH: 42,
    };
    stored.set('ring-cached:12/0/0', cachedTile);

    streamer.update(
      [sel(key, 1000, 100)],
      cache,
      ring,
      'ring-cached',
      1,
      100,
      TILE_UPLOAD_BYTES * 4,
    );
    await flushMicrotasks();

    // Served from TileStore without submitting any JobPool job!
    expect(pool.submitted.length).toBe(0);
    const draws = streamer.update(
      [sel(key, 1000, 100)],
      cache,
      ring,
      'ring-cached',
      2,
      116,
      TILE_UPLOAD_BYTES * 4,
    );
    expect(draws.length).toBe(1);
    expect(draws[0]?.residentLevel).toBe(12);

    // Switching ring cancels any pending work on the new ring when reset.
    streamer.update(
      [sel({ level: 0, ts: 0, tu: 0 }, 50, 200)],
      cache,
      ring,
      'ring-new',
      3,
      132,
      TILE_UPLOAD_BYTES * 4,
    );
    await flushMicrotasks();
    expect(pool.submitted.length).toBeGreaterThan(0);
    streamer.reset();
    expect(pool.cancelledIds.length).toBe(pool.submitted.length);
  });
});
