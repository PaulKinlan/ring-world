import {
  emptyViewState,
  type GenBroadcast,
  type GenJob,
  type GenResult,
  type OverviewData,
  type RenderInit,
  type RenderPass,
  type RingKey,
  type RingSpec,
  type TileData,
  type TileKey,
  tileKeyAt,
  tileKeyString,
  type ViewState,
  type WorkerScope,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { composeLazyRenderWorkerBridges } from '../workers/render-bridges-lazy.ts';
import type { RenderWorldgen, WorldgenSource } from './worldgen-lazy.ts';
import {
  type GenPool,
  INLAND_WATER_DEFER_TIMEOUT_MS,
  INLAND_WATER_PRIORITY,
  linkWorldgen,
  OVERVIEW_PRIORITY,
  planSpawnPrefetchKeys,
  SPAWN_PREFETCH_PRIORITY,
} from './worldgen-link.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

interface SentJob {
  readonly id: number;
  readonly job: GenJob;
  readonly priority: number;
  readonly resolve: (r: GenResult) => void;
  readonly reject: (e: unknown) => void;
}

function fakePool() {
  const sent: SentJob[] = [];
  const cancelled: number[] = [];
  const rawSubmit = vi.fn((job: GenJob, priority: number) => {
    let resolve!: (r: GenResult) => void;
    let reject!: (e: unknown) => void;
    const result = new Promise<GenResult>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const id = sent.length;
    sent.push({ id, job, priority, resolve, reject });
    return { id, result };
  });
  const pool: GenPool = {
    submit: rawSubmit,
    reprioritise() {},
    cancel(id) {
      cancelled.push(id);
    },
    broadcast(_msg: GenBroadcast) {},
  };
  return { pool, sent, cancelled, rawSubmit };
}

function fakeWorldgen(provinceCount = 2): {
  source: WorldgenSource;
  loadSpy: ReturnType<typeof vi.fn>;
} {
  const wg = {
    overviewProvinceCount: () => provinceCount,
    createOverviewInlandWaterForSpec: (_s: RingSpec, width: number, height: number) => ({
      width,
      height,
      added: new Set<number>(),
    }),
    overviewStartColumn: () => 0,
    overviewWaterJob: (ringKey: string, provinceId: number) => ({
      kind: 'genWaterNetwork',
      ringKey,
      provinceId,
      overview: true,
    }),
    overviewProvinceAt: (_s: RingSpec, _col: number, row: number) => row,
    applyInlandWater: () => false,
    needsWorldGeneratorLoad: () => false,
    ensureGeneratorForSpec: async () => {},
  } as unknown as RenderWorldgen;
  const loadSpy = vi.fn(async () => wg);
  return {
    source: { now: () => wg, load: loadSpy },
    loadSpy,
  };
}

function deferredWorldgen(provinceCount = 2): {
  source: WorldgenSource;
  loadSpy: ReturnType<typeof vi.fn>;
} {
  const ready = fakeWorldgen(provinceCount);
  let loaded: RenderWorldgen | null = null;
  const loadSpy = vi.fn(async () => {
    loaded = ready.source.now();
    return loaded as RenderWorldgen;
  });
  return { source: { now: () => loaded, load: loadSpy }, loadSpy };
}

const makeInit = (ports: number, flags: string[] = []): RenderInit =>
  ({
    worldgen: Array.from({ length: ports }, () => ({}) as MessagePort),
    flags,
  }) as unknown as RenderInit;

const makeView = (tick: number, ts0 = 12_345, s = 17.5, u = -3_200): ViewState => ({
  ...emptyViewState(),
  tick,
  ts0,
  s,
  u,
});

function makeBand(job: GenJob): GenResult {
  if (job.kind !== 'genOverview') throw new Error('expected genOverview');
  const rows = job.rows[1] - job.rows[0];
  const data: OverviewData = {
    ringKey: job.ringKey,
    width: job.width,
    height: job.height,
    rows: job.rows,
    albedo: new Uint8Array(job.width * rows * 4),
    heights: new Float32Array(job.width * rows),
  };
  return { kind: 'overview', data };
}

function makeTile(rk: RingKey, key: TileKey, wet = false): TileData {
  return {
    ringKey: rk,
    key,
    size: 2,
    heights: new Float32Array(4),
    slopes: new Float32Array(8),
    materials: new Uint8Array(4),
    minH: 0,
    maxH: 1,
    ...(wet ? { waterSurface: new Float32Array(4) } : {}),
  } as unknown as TileData;
}

const skyPass = (): RenderPass =>
  ({
    name: 'sky',
    uploadOverview() {},
  }) as unknown as RenderPass;

function terrainPass(events: string[] = [], opts: { throwOnPreload?: boolean } = {}) {
  const preloaded: TileData[] = [];
  let assignedPool: GenPool | null = null;
  const pass = {
    name: 'terrain',
    preloadTile(data: TileData) {
      events.push(`preload:${tileKeyString(data.key)}`);
      if (opts.throwOnPreload) throw new Error('gpu upload failed');
      preloaded.push(data);
      return true;
    },
    setJobPool(p: GenPool | null) {
      events.push('setJobPool');
      assignedPool = p;
    },
  } as unknown as RenderPass;
  return { pass, preloaded, getPool: () => assignedPool };
}

const flushMicrotasks = async (n = 4): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

const specA = ringSpecFromName('amber-hollow', presets.great).spec;
const specB = ringSpecFromName('cedar-glass', presets.small).spec;

describe('planSpawnPrefetchKeys (#6558)', () => {
  it('plans fine tiles L2, L1, L0 ahead of rootLevel with tileKeyAt parity on open rings', () => {
    const pos = { ts0: 987_654_321, s: 42.25, u: -12_500, h: 0 };
    const keys = planSpawnPrefetchKeys(specA, pos);
    expect(keys.map((k) => k.level)).toEqual([2, 1, 0, 12]);
    for (const k of keys) {
      expect(k).toEqual(tileKeyAt(pos, k.level, specA.circumferenceM));
    }
  });

  it('clamps rootLevel for cylinder circumferences and deduplicates tiny rings', () => {
    const pos = { ts0: 10, s: 5, u: 100, h: 0 };
    const rama = { ...specA, circumferenceM: 49_152 };
    const islandThree = { ...specA, circumferenceM: 20_480 };
    const tiny128 = { ...specA, circumferenceM: 128 };
    const tiny64 = { ...specA, circumferenceM: 64 };
    expect(planSpawnPrefetchKeys(rama, pos).map((k) => k.level)).toEqual([2, 1, 0, 8]);
    expect(planSpawnPrefetchKeys(islandThree, pos).map((k) => k.level)).toEqual([2, 1, 0, 6]);
    expect(planSpawnPrefetchKeys(tiny128, pos).map((k) => k.level)).toEqual([1, 0]);
    expect(planSpawnPrefetchKeys(tiny64, pos).map((k) => k.level)).toEqual([0]);
  });

  it('returns empty for non-finite coordinates or sub-tile circumferences', () => {
    expect(planSpawnPrefetchKeys(specA, { ts0: Number.NaN, s: 0, u: 0, h: 0 })).toEqual([]);
    expect(
      planSpawnPrefetchKeys(specA, { ts0: 0, s: Number.POSITIVE_INFINITY, u: 0, h: 0 }),
    ).toEqual([]);
    expect(
      planSpawnPrefetchKeys(specA, { ts0: 0, s: 0, u: Number.NEGATIVE_INFINITY, h: 0 }),
    ).toEqual([]);
    expect(
      planSpawnPrefetchKeys({ ...specA, circumferenceM: 32 }, { ts0: 0, s: 0, u: 0, h: 0 }),
    ).toEqual([]);
    expect(
      planSpawnPrefetchKeys({ ...specA, circumferenceM: 0 }, { ts0: 0, s: 0, u: 0, h: 0 }),
    ).toEqual([]);
  });
});

describe('inland-water boot defer gate (#6558)', () => {
  it('defers startInland (and lazy worldgen load) while render-terrain awaits its first tile, then launches on first tile', async () => {
    const f = fakePool();
    const wg = deferredWorldgen(2);
    const link = linkWorldgen({
      makePool: () => f.pool,
      opfsCache: null,
      worldgen: wg.source,
    });
    link.onInit?.(makeInit(1, ['render-sky', 'render-terrain']));
    link.onRing?.(specA);
    const overview = f.sent.filter((s) => s.job.kind === 'genOverview');
    expect(overview.length).toBe(1);
    overview[0]?.resolve(makeBand(overview[0].job));
    await flushMicrotasks();

    expect(wg.loadSpy).not.toHaveBeenCalled();
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork')).toHaveLength(0);

    // First prefetched spawn tile completes -> unblocks inland water immediately.
    link.onView?.(makeView(1));
    const tiles = f.sent.filter((s) => s.job.kind === 'genTile');
    expect(tiles.length).toBe(4);
    const first = tiles[0] as SentJob & { job: Extract<GenJob, { kind: 'genTile' }> };
    first.resolve({ kind: 'tile', data: makeTile(first.job.ringKey, first.job.key) });
    await flushMicrotasks();

    expect(wg.loadSpy).toHaveBeenCalledTimes(1);
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork').length).toBeGreaterThan(0);
  });

  it('defers when TerrainPass is already mounted without render-terrain flag, and falls back after timeout', async () => {
    vi.useFakeTimers();
    const f = fakePool();
    const wg = fakeWorldgen(2);
    const link = linkWorldgen({
      makePool: () => f.pool,
      opfsCache: null,
      worldgen: wg.source,
      inlandDeferTimeoutMs: 250,
    });
    link.onInit?.(makeInit(1));
    link.onRing?.(specA);
    link.onPasses?.([skyPass(), terrainPass().pass], specA);

    const overview = f.sent.filter((s) => s.job.kind === 'genOverview');
    overview[0]?.resolve(makeBand(overview[0].job));
    await flushMicrotasks();
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork')).toHaveLength(0);

    vi.advanceTimersByTime(249);
    await flushMicrotasks();
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork')).toHaveLength(0);

    vi.advanceTimersByTime(1);
    await flushMicrotasks();
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork').length).toBeGreaterThan(0);
    expect(INLAND_WATER_DEFER_TIMEOUT_MS).toBe(5_000);
  });

  it('flushes deferred inland water immediately when onPasses confirms sky-only (no terrain pass)', async () => {
    const f = fakePool();
    const wg = fakeWorldgen(2);
    const link = linkWorldgen({ makePool: () => f.pool, opfsCache: null, worldgen: wg.source });
    link.onInit?.(makeInit(1, ['render-sky', 'render-terrain']));
    link.onRing?.(specA);
    const overview = f.sent.filter((s) => s.job.kind === 'genOverview');
    overview[0]?.resolve(makeBand(overview[0].job));
    await flushMicrotasks();
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork')).toHaveLength(0);

    link.onPasses?.([skyPass()], specA);
    await flushMicrotasks();
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork').length).toBeGreaterThan(0);
  });

  it('clears deferred inland-water timer on ring switch and onStop without firing stale work', async () => {
    vi.useFakeTimers();
    const f = fakePool();
    const wg = fakeWorldgen(2);
    const link = linkWorldgen({
      makePool: () => f.pool,
      opfsCache: null,
      worldgen: wg.source,
      inlandDeferTimeoutMs: 100,
    });
    link.onInit?.(makeInit(1, ['render-sky', 'render-terrain']));
    link.onRing?.(specA);
    f.sent[0]?.resolve(makeBand(f.sent[0].job));
    await flushMicrotasks();
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork')).toHaveLength(0);

    // Switch to ring B before timeout; ring A's timer must not fire.
    link.onRing?.(specB);
    vi.advanceTimersByTime(100);
    await flushMicrotasks();
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork')).toHaveLength(0);

    // Complete ring B overview, then stop before timeout; timer must not fire.
    const overviewB = f.sent.filter((s) => s.job.kind === 'genOverview')[1];
    overviewB?.resolve(makeBand(overviewB.job));
    await flushMicrotasks();
    link.onStop?.();
    vi.advanceTimersByTime(500);
    await flushMicrotasks();
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork')).toHaveLength(0);
  });
});

describe('early spawn terrain prefetch (#6558)', () => {
  it('kicks before onPasses on first tick > 0, ignores invalid views, and prioritizes fine tiles ahead of root', () => {
    const f = fakePool();
    const link = linkWorldgen({
      makePool: () => f.pool,
      opfsCache: null,
      worldgen: fakeWorldgen().source,
    });
    link.onInit?.(makeInit(1, ['render-terrain']));
    link.onRing?.(specA);

    link.onView?.(makeView(0));
    link.onView?.(makeView(1, Number.NaN, 0, 0));
    expect(f.sent).toHaveLength(0);

    const view = makeView(2, 100, 12, -500);
    link.onView?.(view);
    link.onView?.(makeView(3, 101, 0, 0)); // Already kicked for this ring.

    expect(f.sent.map((s) => s.job.kind)).toEqual(['genTile', 'genTile', 'genTile', 'genTile']);
    expect(f.sent.map((s) => (s.job as Extract<GenJob, { kind: 'genTile' }>).key.level)).toEqual([
      2, 1, 0, 12,
    ]);
    expect(f.sent.map((s) => s.priority)).toEqual([
      SPAWN_PREFETCH_PRIORITY,
      SPAWN_PREFETCH_PRIORITY + 1,
      SPAWN_PREFETCH_PRIORITY + 2,
      SPAWN_PREFETCH_PRIORITY + 3,
    ]);
    expect(SPAWN_PREFETCH_PRIORITY).toBeGreaterThan(OVERVIEW_PRIORITY);
    expect(SPAWN_PREFETCH_PRIORITY).toBeLessThan(INLAND_WATER_PRIORITY);
  });

  it('emits boot.terrain_ready_ms once, flushes into preloadTile BEFORE setJobPool without duplicates, and forwards wet tiles to WaterPass', async () => {
    const eventSpy = vi.spyOn(obs, 'event');
    const f = fakePool();
    const link = linkWorldgen({
      makePool: () => f.pool,
      opfsCache: null,
      worldgen: fakeWorldgen().source,
    });
    link.onInit?.(makeInit(1, ['render-terrain']));
    link.onRing?.(specA);
    link.onView?.(makeView(1));

    const first = f.sent[0] as SentJob & { job: Extract<GenJob, { kind: 'genTile' }> };
    const second = f.sent[1] as SentJob & { job: Extract<GenJob, { kind: 'genTile' }> };
    first.resolve({ kind: 'tile', data: makeTile(first.job.ringKey, first.job.key, true) });
    second.resolve({ kind: 'tile', data: makeTile(second.job.ringKey, second.job.key, false) });
    await flushMicrotasks();

    const terrainEvents = () =>
      eventSpy.mock.calls.filter(([name]) => name === 'boot.terrain_ready_ms');
    expect(terrainEvents()).toHaveLength(1);

    const order: string[] = [];
    const tp = terrainPass(order);
    const upserted: TileData[] = [];
    const waterPass = {
      name: 'water',
      upsertTile: (t: TileData) => {
        upserted.push(t);
        return true;
      },
    } as unknown as RenderPass;

    link.onPasses?.([skyPass(), waterPass, tp.pass], specA);
    expect(order).toEqual([
      `preload:${tileKeyString(first.job.key)}`,
      `preload:${tileKeyString(second.job.key)}`,
      'setJobPool',
    ]);
    expect(upserted.map((t) => tileKeyString(t.key))).toEqual([tileKeyString(first.job.key)]);

    // Second onPasses (e.g. Stage-2 pass addition) must NOT re-preload already flushed tiles.
    link.onPasses?.([skyPass(), waterPass, tp.pass], specA);
    expect(tp.preloaded).toHaveLength(2);
    expect(terrainEvents()).toHaveLength(1);
  });

  it('deduplicates in-flight TerrainPass genTile requests and preloads only non-handed-out prefetches', async () => {
    const f = fakePool();
    const link = linkWorldgen({
      makePool: () => f.pool,
      opfsCache: null,
      worldgen: fakeWorldgen().source,
    });
    link.onInit?.(makeInit(1, ['render-terrain']));
    link.onRing?.(specA);
    link.onView?.(makeView(1));
    expect(f.rawSubmit).toHaveBeenCalledTimes(4);

    const tp = terrainPass();
    link.onPasses?.([skyPass(), tp.pass], specA);
    const poolForTerrain = tp.getPool() as GenPool;

    // TerrainPass asks for the exact same L2 tile already in flight.
    const l2Job = f.sent[0] as SentJob & { job: Extract<GenJob, { kind: 'genTile' }> };
    const dupHandle = poolForTerrain.submit(
      { kind: 'genTile', ringKey: l2Job.job.ringKey, key: l2Job.job.key },
      -100,
    );
    expect(dupHandle.id).toBe(l2Job.id);
    expect(f.sent.filter((s) => s.job.kind === 'genTile')).toHaveLength(4);

    const l2Tile = makeTile(l2Job.job.ringKey, l2Job.job.key);
    l2Job.resolve({ kind: 'tile', data: l2Tile });
    expect(await dupHandle.result).toEqual({ kind: 'tile', data: l2Tile });
    await flushMicrotasks();
    // Handed-out job belongs to TerrainPass; preloadTile must NOT be called for it.
    expect(tp.preloaded).toHaveLength(0);

    // Non-handed-out L1 prefetch resolves after onPasses -> preloaded directly.
    const l1Job = f.sent[1] as SentJob & { job: Extract<GenJob, { kind: 'genTile' }> };
    l1Job.resolve({ kind: 'tile', data: makeTile(l1Job.job.ringKey, l1Job.job.key) });
    await flushMicrotasks();
    expect(tp.preloaded.map((t) => t.key.level)).toEqual([1]);
  });

  it('routes queued and live terrain tiles to terrain and groundcover, not trees', async () => {
    const f = fakePool();
    const link = linkWorldgen({
      makePool: () => f.pool,
      opfsCache: null,
      worldgen: fakeWorldgen().source,
    });
    link.onInit?.(makeInit(1, ['render-terrain']));
    link.onRing?.(specA);
    link.onView?.(makeView(1));

    const resolveTile = async (index: number) => {
      const sent = f.sent[index];
      if (sent?.job.kind !== 'genTile') throw new Error('expected terrain prefetch');
      const data = makeTile(sent.job.ringKey, sent.job.key);
      sent.resolve({ kind: 'tile', data });
      await flushMicrotasks();
      return data;
    };
    const queued = await resolveTile(0);
    const terrain = terrainPass();
    const groundcover = vi.fn(() => true);
    const trees = vi.fn(() => true);
    link.onPasses?.(
      [
        skyPass(),
        terrain.pass,
        { name: 'groundcover', preloadTile: groundcover } as unknown as RenderPass,
        { name: 'trees', preloadTile: trees } as unknown as RenderPass,
      ],
      specA,
    );
    const live = await resolveTile(1);
    expect(terrain.preloaded).toEqual([queued, live]);
    expect(groundcover.mock.calls).toEqual([[queued], [live]]);
    expect(trees).not.toHaveBeenCalled();
  });

  it('isolates preloadTile errors via obs.error', async () => {
    const errSpy = vi.spyOn(obs, 'error');
    const f = fakePool();
    const link = linkWorldgen({
      makePool: () => f.pool,
      opfsCache: null,
      worldgen: fakeWorldgen().source,
    });
    link.onInit?.(makeInit(1, ['render-terrain']));
    link.onRing?.(specA);
    link.onView?.(makeView(1));
    const first = f.sent[0] as SentJob & { job: Extract<GenJob, { kind: 'genTile' }> };
    first.resolve({ kind: 'tile', data: makeTile(first.job.ringKey, first.job.key) });
    await flushMicrotasks();

    const tp = terrainPass([], { throwOnPreload: true });
    expect(() => link.onPasses?.([tp.pass], specA)).not.toThrow();
    expect(errSpy).toHaveBeenCalledWith(expect.any(Error), { kind: 'render.terrain.preload' });
  });

  it('cancels and drops stale tiles on ring switch and does not prefetch ring B with ring A coordinates', async () => {
    const eventSpy = vi.spyOn(obs, 'event');
    const f = fakePool();
    const link = linkWorldgen({
      makePool: () => f.pool,
      opfsCache: null,
      worldgen: fakeWorldgen().source,
    });
    link.onInit?.(makeInit(1, ['render-terrain']));
    link.onRing?.(specA);
    link.onView?.(makeView(1, 500, 10, 200));

    const a0 = f.sent[0] as SentJob & { job: Extract<GenJob, { kind: 'genTile' }> };
    const a1 = f.sent[1] as SentJob & { job: Extract<GenJob, { kind: 'genTile' }> };
    a0.resolve({ kind: 'tile', data: makeTile(a0.job.ringKey, a0.job.key) });
    await flushMicrotasks();
    expect(f.sent).toHaveLength(4);

    // Switch to ring B before remaining ring A jobs complete.
    link.onRing?.(specB);
    expect(f.cancelled).toEqual([1, 2, 3]);
    // Must NOT prefetch ring B using ring A's stale lastView.
    expect(f.sent.filter((s) => s.job.kind === 'genTile')).toHaveLength(4);

    // Late resolution of ring A job must be ignored.
    const countBefore = eventSpy.mock.calls.filter(([n]) => n === 'boot.terrain_ready_ms').length;
    a1.resolve({ kind: 'tile', data: makeTile(a1.job.ringKey, a1.job.key) });
    await flushMicrotasks();
    expect(eventSpy.mock.calls.filter(([n]) => n === 'boot.terrain_ready_ms')).toHaveLength(
      countBefore,
    );

    // Fresh view on ring B kicks prefetch for ring B.
    link.onView?.(makeView(2, 10, 0, 0));
    const bTiles = f.sent.slice(4);
    expect(bTiles).toHaveLength(4);
    expect(bTiles.every((s) => s.job.kind === 'genTile' && s.job.ringKey === ringKey(specB))).toBe(
      true,
    );

    const tp = terrainPass();
    link.onPasses?.([tp.pass], specB);
    // Completed ring A tile a0 must NOT be preloaded onto ring B.
    expect(tp.preloaded).toHaveLength(0);
  });

  it('cancels prefetch on sky-only onPasses and cleans up on onStop', async () => {
    const f = fakePool();
    const origSubmit = f.pool.submit;
    const link = linkWorldgen({
      makePool: () => f.pool,
      opfsCache: null,
      worldgen: fakeWorldgen().source,
    });
    link.onInit?.(makeInit(1, ['render-terrain']));
    link.onRing?.(specA);
    link.onView?.(makeView(1));
    expect(f.pool.submit).not.toBe(origSubmit);

    link.onPasses?.([skyPass()], specA);
    expect(f.cancelled).toEqual([0, 1, 2, 3]);
    // Subsequent onView after sky-only onPasses must not re-kick prefetch.
    link.onView?.(makeView(2));
    expect(f.sent.filter((s) => s.job.kind === 'genTile')).toHaveLength(4);

    link.onStop?.();
    expect(f.pool.submit).toBe(origSubmit);
  });
});

describe('composeLazyRenderWorkerBridges onView/onStop forwarding (#6558)', () => {
  it('forwards onView and onStop to baseHooks and isolates thrown errors', () => {
    const scope = { addEventListener() {} } as unknown as Pick<WorkerScope, 'addEventListener'>;
    const seenViews: number[] = [];
    let stops = 0;
    const hooks = composeLazyRenderWorkerBridges(scope, {
      onView(v) {
        seenViews.push(v.tick);
      },
      onStop() {
        stops++;
      },
    });
    hooks.onView?.(makeView(7));
    hooks.onStop?.();
    expect(seenViews).toEqual([7]);
    expect(stops).toBe(1);

    const throwing = composeLazyRenderWorkerBridges(scope, {
      onView() {
        throw new Error('boom view');
      },
      onStop() {
        throw new Error('boom stop');
      },
    });
    expect(() => throwing.onView?.(makeView(8))).not.toThrow();
    expect(() => throwing.onStop?.()).not.toThrow();
  });
});
