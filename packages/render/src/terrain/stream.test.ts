import {
  type CraftTelemetry,
  type GenJob,
  type GenResult,
  type ObsPortMessage,
  type ObsRecord,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
  tileKeyString,
  tilesMetric,
} from '@arcward/core';
import { flushAll, initObs, stopObs } from '@arcward/obs';
import { ringKey as computeRingKey, ringSpecFromName } from '@arcward/ringspec';
import { CancelledError } from '@arcward/transport';
import { describe, expect, it } from 'vitest';
import { computeCraftLookaheadInto, createCraftLookaheadVector } from '../craft/lookahead.ts';
import { defaultCraftTelemetry } from '../craft/pass.ts';
import { debugRing } from '../debug/ring.ts';
import { TILE_UPLOAD_BYTES, TileLayerPool } from './cache.ts';
import { type SelectedTile, selectTiles } from './select.ts';
import {
  type CraftTileBiasContext,
  type TileJobClient,
  type TileStore,
  TileStreamer,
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

  it('includes all generation-affecting RingSpec fields in @arcward/ringspec ringKey (excluding name)', () => {
    const base = debugRing();
    const renamed = { ...base, name: 'other-display-name' };
    const tallerRim = { ...base, rimWallHeightM: base.rimWallHeightM + 500 };
    const wetter = { ...base, oceanFraction: 0.75 };
    const heavier = { ...base, gravityG: 1.4 };

    expect(computeRingKey(renamed)).toBe(computeRingKey(base));
    expect(computeRingKey(tallerRim)).not.toBe(computeRingKey(base));
    expect(computeRingKey(wetter)).not.toBe(computeRingKey(base));
    expect(computeRingKey(heavier)).not.toBe(computeRingKey(base));
  });

  it('replaces a fallback-only ancestor when cache is full so leaf uploads never deadlock', async () => {
    const pool = new MockJobPool();
    // Exact 2-layer pool: leaf A + ancestor P of leaf B occupy both slots.
    const cache = new TileLayerPool(2);
    const streamer = new TileStreamer(pool);
    const ring = debugRing();

    const leafA: TileKey = { level: 0, ts: 0, tu: 0 };
    const leafB: TileKey = { level: 0, ts: 2, tu: 0 };
    const ancestorP: TileKey = { level: 1, ts: 1, tu: 0 };

    const mkTile = (key: TileKey, h: number): TileData => ({
      key,
      ringKey: 'ring-cap',
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(h),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
      minH: h,
      maxH: h,
    });

    // Seed slot 0 = exact leaf A, slot 1 = fallback ancestor P of leaf B.
    cache.allocate(mkTile(leafA, 10), 1);
    cache.allocate(mkTile(ancestorP, 20), 1);

    const selected = [sel(leafA, 20, 300), sel(leafB, 40, 250)];
    // Frame 2: leaf A exact, leaf B falls back to P, job submitted for leaf B.
    const draws1 = streamer.update(
      selected,
      cache,
      ring,
      'ring-cap',
      2,
      100,
      TILE_UPLOAD_BYTES * 4,
    );
    expect(draws1.length).toBe(2);
    expect(streamer.stats.fallbackDraws).toBe(1);

    const jobB = pool.submitted.find(
      (e) => e.job.kind === 'genTile' && tileKeyString(e.job.key) === '0/2/0',
    );
    expect(jobB).toBeDefined();
    pool.completeTile(jobB?.id as number, 35);
    await flushMicrotasks();

    // Frame 3: leaf B is ready and MUST replace fallback P instead of deadlocking.
    const uploadedKeys: string[] = [];
    const draws2 = streamer.update(
      selected,
      cache,
      ring,
      'ring-cap',
      3,
      116,
      TILE_UPLOAD_BYTES * 4,
      (_layer, data) => uploadedKeys.push(tileKeyString(data.key)),
    );
    expect(uploadedKeys).toEqual(['0/2/0']);
    expect(draws2.length).toBe(2);
    expect(streamer.stats.fallbackDraws).toBe(0);
    expect(draws2.every((d) => d.residentLevel === 0)).toBe(true);
    expect(cache.size).toBe(2);
  });

  it('reports instantaneous resident/queued gauges across multiple frames without summing (#575)', async () => {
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
      const ring = debugRing();
      const cache = new TileLayerPool(8);
      const pool = new MockJobPool();
      const streamer = new TileStreamer(pool);
      const k0: TileKey = { level: 0, ts: 0, tu: 0 };
      const k1: TileKey = { level: 0, ts: 1, tu: 0 };
      const mkTile = (key: TileKey): TileData => ({
        key,
        ringKey: 'ring-gauge',
        heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES),
        material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
        minH: 0,
        maxH: 0,
      });
      cache.allocate(mkTile(k0), 1);

      const selected = [sel(k0, 20, 300), sel(k1, 40, 250)];
      for (let f = 1; f <= 5; f++) {
        streamer.update(selected, cache, ring, 'ring-gauge', f, f * 16, TILE_UPLOAD_BYTES * 4);
      }
      flushAll();
      channel.port1.postMessage({ __drain: true });
      await drained;

      const byName = new Map(
        records
          .filter((r): r is Extract<ObsRecord, { k: 'count' }> => r.k === 'count')
          .map((r) => [r.n, r.v]),
      );
      expect(byName.get(tilesMetric('resident'))).toBe(cache.size);
      expect(cache.size).toBe(1);
      expect(byName.get(tilesMetric('queued'))).toBe(streamer.stats.inFlight);
      expect(streamer.stats.inFlight).toBeGreaterThan(0);
    } finally {
      stopObs();
      channel.port1.close();
      channel.port2.close();
    }
  });

  it('guards NaN maxOutstanding/nowMs, synchronous pool.submit throws, and failing store.put (#710)', async () => {
    const ring = debugRing();
    const cache = new TileLayerPool(16);

    // 1. Synchronous throw in pool.submit must not leak #inFlight slots and must record failure.
    let failSubmit = true;
    const innerPool = new MockJobPool();
    const flakyPool: TileJobClient = {
      submit(job, priority) {
        if (failSubmit) throw new Error('pool closed');
        return innerPool.submit(job, priority);
      },
      reprioritise(id, priority) {
        innerPool.reprioritise(id, priority);
      },
      cancel(id) {
        innerPool.cancel(id);
      },
    };

    // 2. Optional store.put throwing synchronously must not drop completed tiles.
    const throwingStore: TileStore = {
      get: async () => null,
      put() {
        throw new Error('OPFS quota exceeded');
      },
    };

    const streamer = new TileStreamer(flakyPool, {
      store: throwingStore,
      maxOutstanding: Number.NaN,
    });
    const k0: TileKey = { level: 0, ts: 0, tu: 0 };
    const selected = [sel(k0, 20, 300)];

    streamer.update(selected, cache, ring, 'ring-guard', 1, Number.NaN, TILE_UPLOAD_BYTES * 4);
    await flushMicrotasks();
    expect(streamer.stats.inFlight).toBe(0);
    // Both leaf 0/0/0 and fallback root 12/0/0 threw synchronously on submit without leaking #inFlight.
    expect(streamer.stats.failed).toBe(2);

    // After backoff expires, allow submit to succeed; throwing store.put must not prevent upload.
    failSubmit = false;
    const futureMs = Date.now() + 5_000;
    streamer.update(selected, cache, ring, 'ring-guard', 2, futureMs, TILE_UPLOAD_BYTES * 4);
    await flushMicrotasks();
    const job = innerPool.submitted.find(
      (e) => e.job.kind === 'genTile' && tileKeyString(e.job.key) === '0/0/0',
    );
    expect(job).toBeDefined();
    innerPool.completeTile(job?.id as number, 12);
    await flushMicrotasks();

    // Non-finite nowMs on upload frame must not poison latency stats with NaN.
    const draws = streamer.update(
      selected,
      cache,
      ring,
      'ring-guard',
      3,
      Number.NaN,
      TILE_UPLOAD_BYTES * 4,
    );
    expect(draws.length).toBe(1);
    expect(streamer.stats.uploaded).toBe(1);
    expect(Number.isFinite(streamer.stats.totalRequestToVisibleMs)).toBe(true);
    expect(Number.isFinite(streamer.stats.requestToVisibleP95Ms)).toBe(true);
  });

  it('keeps resident immediate parent L+1 warm for morphing tiles when cache has headroom (#1055)', () => {
    const ring = debugRing();
    const ringKey = 'ring-morph-parent';
    const cache = new TileLayerPool(128);
    const streamer = new TileStreamer(null);

    const childKey: TileKey = { level: 3, ts: 2, tu: 0 };
    const pKey: TileKey = { level: 4, ts: 1, tu: 0 };
    const mkTile = (key: TileKey): TileData => ({
      key,
      ringKey,
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(10),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
      minH: 10,
      maxH: 10,
    });
    cache.allocate(mkTile(pKey), 1);
    cache.allocate(mkTile(childKey), 1);

    const morphSel: SelectedTile = {
      ...sel(childKey, 1200, 400),
      morph: 0.5,
      morphStart: 1000,
      morphEnd: 1400,
    };

    streamer.update([morphSel], cache, ring, ringKey, 25, 100, TILE_UPLOAD_BYTES * 4);
    const parentSlot = cache.get(pKey, ringKey);
    expect(parentSlot).not.toBeNull();
    expect(parentSlot?.lastUsedFrame).toBe(25);
  });

  it('preserves exact default radial priority when craftBias is omitted or inactive (#1101)', () => {
    const ring = debugRing();
    const viewPos = { ts0: 100, s: 0, u: 0 };
    const forward = sel({ level: 1, ts: 54, tu: 0 }, 300, 120);
    const trailing = sel({ level: 1, ts: 46, tu: 0 }, 300, 120);

    const poolDefault = new MockJobPool();
    const streamerDefault = new TileStreamer(poolDefault);
    streamerDefault.update(
      [forward, trailing],
      new TileLayerPool(64),
      ring,
      'ring-radial',
      1,
      1000,
      TILE_UPLOAD_BYTES * 4,
    );

    const inactiveVec = createCraftLookaheadVector();
    const poolInactive = new MockJobPool();
    const streamerInactive = new TileStreamer(poolInactive);
    streamerInactive.update(
      [forward, trailing],
      new TileLayerPool(64),
      ring,
      'ring-radial',
      1,
      1000,
      TILE_UPLOAD_BYTES * 4,
      undefined,
      2,
      undefined,
      0,
      { lookahead: inactiveVec, viewPos },
    );

    const toPrios = (pool: MockJobPool) =>
      new Map(
        pool.submitted
          .filter(
            (e): e is MockEntry & { job: Extract<GenJob, { kind: 'genTile' }> } =>
              e.job.kind === 'genTile',
          )
          .map((e) => [tileKeyString(e.job.key), e.priority]),
      );

    const pDefault = toPrios(poolDefault);
    const pInactive = toPrios(poolInactive);
    expect(pInactive.get('1/54/0')).toBe(pDefault.get('1/54/0'));
    expect(pInactive.get('1/46/0')).toBe(pDefault.get('1/46/0'));
    // Symmetric distances without velocity bias produce identical priorities.
    expect(pDefault.get('1/54/0')).toBe(pDefault.get('1/46/0'));
  });

  it('prioritizes forward craft corridor tiles ahead of trailing wake while keeping fallback roots first (#1101)', () => {
    const ring = debugRing();
    const viewPos = { ts0: 100, s: 0, u: 0 };
    const telemetry: CraftTelemetry = {
      ...defaultCraftTelemetry(),
      tier: 'flycycle',
      mounted: true,
      velS: 95,
      velU: 0,
      velH: 0,
      speedMps: 95,
      altAglM: 35,
      boostActive: true,
    };
    const lookahead = computeCraftLookaheadInto(
      telemetry,
      ring,
      true,
      createCraftLookaheadVector(),
    );
    expect(lookahead.active).toBe(true);
    const craftBias: CraftTileBiasContext = { lookahead, viewPos };

    // Symmetric selected tiles ahead (+s) vs behind (-s), plus symmetric prefetch tiles.
    const fwdSel = sel({ level: 1, ts: 54, tu: 0 }, 300, 120);
    const backSel = sel({ level: 1, ts: 46, tu: 0 }, 300, 120);
    const fwdPf = sel({ level: 2, ts: 30, tu: 0 }, 500, 100);
    const backPf = sel({ level: 2, ts: 20, tu: 0 }, 500, 100);

    const pool = new MockJobPool();
    const streamer = new TileStreamer(pool);
    streamer.update(
      [fwdSel, backSel],
      new TileLayerPool(64),
      ring,
      'ring-craft',
      1,
      1000,
      TILE_UPLOAD_BYTES * 4,
      undefined,
      2,
      [fwdPf, backPf],
      2,
      craftBias,
    );

    const byKey = new Map(
      pool.submitted
        .filter(
          (e): e is MockEntry & { job: Extract<GenJob, { kind: 'genTile' }> } =>
            e.job.kind === 'genTile',
        )
        .map((e) => [tileKeyString(e.job.key), e.priority]),
    );

    const pFwd = byKey.get('1/54/0') as number;
    const pBack = byKey.get('1/46/0') as number;
    const pFwdPf = byKey.get('2/30/0') as number;
    const pBackPf = byKey.get('2/20/0') as number;
    expect(pFwd).toBeLessThan(pBack);
    expect(pFwdPf).toBeLessThan(pBackPf);
    // Active visible tiles still beat prefetch tiles, and fallback roots stay < -5_000.
    expect(pBack).toBeLessThan(pFwdPf);
    const rootPrios = [...byKey.entries()].filter(([k]) => k.startsWith('12/')).map(([, p]) => p);
    expect(rootPrios.length).toBeGreaterThan(0);
    for (const rp of rootPrios) {
      expect(rp).toBeLessThan(-5_000);
      expect(rp).toBeLessThan(pFwd);
    }
  });

  it('caps fallback root streaming and ancestor lookup at maxTerrainLevelForCircumference on native O-Neill cylinders (#2219)', () => {
    const islandThree = {
      ...debugRing(),
      radiusM: 3_200,
      circumferenceM: 20_480,
      widthM: 32_000,
      ends: 'caps' as const,
      bands: 6,
    };
    const pool = new MockJobPool();
    const streamer = new TileStreamer(pool);
    const cache = new TileLayerPool(64);
    const selected = [sel({ level: 0, ts: 26, tu: 0 }, 100, 300)];
    streamer.update(
      selected,
      cache,
      islandThree,
      'island-three-key',
      1,
      1000,
      TILE_UPLOAD_BYTES * 8,
    );
    const levels = pool.submitted
      .filter(
        (e): e is MockEntry & { job: Extract<GenJob, { kind: 'genTile' }> } =>
          e.job.kind === 'genTile',
      )
      .map((e) => e.job.key.level);
    expect(levels).toContain(0);
    expect(levels).toContain(6);
    expect(levels.every((lvl) => lvl <= 6)).toBe(true);
  });

  it('converges to zero fallbacks after high-speed flight descent on a saturated 256-slot cache with surround roots (#7009)', async () => {
    const ring = {
      ...ringSpecFromName('gosni-monbol', { ringClass: 'small' }).spec,
      terrainVersion: 2 as const,
    };
    const ringKey = 'ring-flight-descent-7009';
    const pool = new MockJobPool();
    const cache = new TileLayerPool(256);
    const streamer = new TileStreamer(pool);

    const completeAllPending = () => {
      for (const id of [...pool.entries.keys()]) {
        pool.completeTile(id, 80);
      }
    };

    // Build 25 surrounding L12 look-ahead roots like updateTerrainLookAhead emits during flight.
    const surroundRoots: SelectedTile[] = [];
    for (let dts = -2; dts <= 2; dts++) {
      for (let dtu = -2; dtu <= 2; dtu++) {
        surroundRoots.push(
          sel({ level: 12, ts: (dts + 64) % 2, tu: dtu }, 1 + Math.abs(dts) * 100, 1000),
        );
      }
    }

    // Phase 1: High-altitude flight saturates the 256-slot pool with coarse tiles + surround roots.
    let frame = 1;
    for (const alt of [2500, 1200, 450]) {
      const flightSel = selectTiles({
        ring,
        cam: { ts0: 2040, s: 36, u: -158, h: alt },
        yaw: (334 * Math.PI) / 180,
        pitch: -0.15,
        fovRad: 1.2,
        aspect: 2880 / 1640,
        viewportHeight: 1640,
        quality: 'low',
        refH: 79,
        maxTiles: 256,
      });
      for (let step = 0; step < 6; step++) {
        streamer.update(
          flightSel,
          cache,
          ring,
          ringKey,
          frame++,
          frame * 16,
          TILE_UPLOAD_BYTES * 32,
          undefined,
          flightSel.length,
          surroundRoots,
          surroundRoots.length,
        );
        completeAllPending();
        await flushMicrotasks();
      }
    }
    expect(cache.size).toBe(256);

    // Phase 2: Descend to ground level (h=79 m, looking slightly up the wooded hillside).
    // Before #7009, pinned safety/surround roots deadlocked near L0-L2 uploads on coarse fallbacks.
    const groundSel = selectTiles({
      ring,
      cam: { ts0: 2040, s: 36, u: -158, h: 79.3 },
      yaw: (334 * Math.PI) / 180,
      pitch: (20.1 * Math.PI) / 180,
      fovRad: 1.2,
      aspect: 2880 / 1640,
      viewportHeight: 1640,
      quality: 'low',
      refH: 79,
      maxTiles: 256,
    });
    expect(groundSel.length).toBeGreaterThan(200);

    let draws: readonly ReturnType<TileStreamer['update']>[number][] = [];
    for (let step = 0; step < 40; step++) {
      draws = streamer.update(
        groundSel,
        cache,
        ring,
        ringKey,
        frame++,
        frame * 16,
        TILE_UPLOAD_BYTES * 32,
        undefined,
        groundSel.length,
        surroundRoots,
        surroundRoots.length,
      );
      completeAllPending();
      await flushMicrotasks();
    }

    expect(draws.length).toBe(groundSel.length);
    expect(streamer.stats.missingDraws).toBe(0);
    expect(streamer.stats.fallbackDraws).toBe(0);
    expect(streamer.stats.readyQueue).toBe(0);
    for (const d of draws) {
      if (d.selected.key.level <= 2) {
        expect(d.residentLevel).toBe(d.selected.key.level);
      }
    }
  });

  it('reclaims a sole-dependent L12 root fallback and prioritizes near leaves over distant exact tiles and surround roots (#7009)', async () => {
    const ring = debugRing();
    const ringKey = 'ring-tier-evict-7009';
    const pool = new MockJobPool();
    // capacity = 64 activates root protection (`cache.capacity >= 64`).
    const cache = new TileLayerPool(64);
    const streamer = new TileStreamer(pool);

    const mkTile = (key: TileKey, h: number): TileData => ({
      key,
      ringKey,
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(h),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
      minH: h,
      maxH: h,
    });

    // Seed 63 distant exact tiles + 1 L12 root backing a single near L0 leaf.
    const selected: SelectedTile[] = [];
    for (let i = 0; i < 63; i++) {
      const k: TileKey = { level: 8, ts: i + 10, tu: 0 };
      cache.allocate(mkTile(k, 10), 1);
      selected.push(sel(k, 40_000 + i * 500, 18));
    }
    const rootKey: TileKey = { level: 12, ts: 0, tu: 0 };
    cache.allocate(mkTile(rootKey, 5), 1);
    const nearLeaf: TileKey = { level: 0, ts: 0, tu: 0 };
    selected.push(sel(nearLeaf, 25, 320));

    // Also include an extra missing near leaf so selected.length (65) > capacity (64) exercises Tier 3,
    // plus an off-screen surround root that must never preempt near leaves or trigger requests when full.
    const nearLeaf2: TileKey = { level: 0, ts: 1, tu: 0 };
    selected.push(sel(nearLeaf2, 35, 280));
    const surroundRoot = sel({ level: 12, ts: 1, tu: 1 }, 100, 1000);

    // Frame 2: nearLeaf & nearLeaf2 fall back to rootKey (12/0/0); surround root is skipped when full.
    streamer.update(
      selected,
      cache,
      ring,
      ringKey,
      2,
      100,
      TILE_UPLOAD_BYTES * 8,
      undefined,
      selected.length,
      [surroundRoot],
      1,
    );
    expect(streamer.stats.fallbackDraws).toBe(2);
    const submittedKeys = pool.submitted
      .filter(
        (e): e is MockEntry & { job: Extract<GenJob, { kind: 'genTile' }> } =>
          e.job.kind === 'genTile',
      )
      .map((e) => tileKeyString(e.job.key));
    expect(submittedKeys).toContain('0/0/0');
    expect(submittedKeys).toContain('0/1/0');
    expect(submittedKeys).not.toContain('12/1/1');

    // Complete both near L0 leaves.
    for (const id of [...pool.entries.keys()]) {
      pool.completeTile(id, 90);
    }
    await flushMicrotasks();

    // Frame 3: both urgent near L0 leaves MUST upload (Tier 3 evicts furthest L8 tile + Tier 2 replaces L12 root).
    const draws = streamer.update(
      selected,
      cache,
      ring,
      ringKey,
      3,
      116,
      TILE_UPLOAD_BYTES * 8,
      undefined,
      selected.length,
      [surroundRoot],
      1,
    );
    const nearDraw1 = draws.find((d) => tileKeyString(d.selected.key) === '0/0/0');
    const nearDraw2 = draws.find((d) => tileKeyString(d.selected.key) === '0/1/0');
    expect(nearDraw1?.residentLevel).toBe(0);
    expect(nearDraw2?.residentLevel).toBe(0);
  });
});
